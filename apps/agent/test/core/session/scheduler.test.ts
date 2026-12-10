import type { ManualCompactionResult } from "@answra/shared/schema";
import { describe, expect, it } from "vitest";
import type {
  SessionCompactionRequest,
  SessionCompactor,
  TurnExecutor,
  TurnFinish,
  TurnId,
  TurnRunContext,
  TurnStart,
  TurnSteerPort,
} from "../../../src/core/session/contracts";
import { turnId } from "../../../src/core/session/contracts";
import { SessionItemRecorder } from "../../../src/core/session/itemRecorder";
import { TurnScheduler } from "../../../src/core/session/scheduler";
import { SessionFrameBus } from "../../../src/core/session/sessionFrameBus";
import type { SessionItemStore } from "../../../src/core/transcript/itemStore";
import {
  createSessionFixture,
  TEST_SESSION_ID,
  TEST_TURN_ID,
  TEST_TURN_ID_2,
  TEST_TURN_RUNTIME,
  userMessage,
} from "./fixtures";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolveResult, rejectResult) => {
    resolve = resolveResult;
    reject = rejectResult;
  });
  return { promise, resolve, reject };
}

class FakeTurnExecutor implements TurnExecutor {
  readonly starts: TurnStart[] = [];
  readonly runtimes: TurnRunContext[] = [];
  private readonly runs = new Map<string, Deferred<TurnFinish>>();
  private readonly starters = new Map<string, Deferred<TurnStart>>();
  private readonly steerPorts = new Map<string, TurnSteerPort>();

  run(
    turn: TurnStart,
    runtime: TurnRunContext,
    signal: AbortSignal,
    steer?: TurnSteerPort,
  ): Promise<TurnFinish> {
    this.starts.push(turn);
    this.runtimes.push(runtime);
    if (steer !== undefined) this.steerPorts.set(turn.turnId, steer);
    const run = deferred<TurnFinish>();
    this.runs.set(turn.turnId, run);
    this.starters.get(turn.turnId)?.resolve(turn);
    if (signal.aborted) {
      run.resolve({ turnId: turn.turnId, outcome: "aborted", reason: "cancelled" });
    } else {
      signal.addEventListener(
        "abort",
        () => {
          run.resolve({ turnId: turn.turnId, outcome: "aborted", reason: "cancelled" });
        },
        { once: true },
      );
    }
    return run.promise;
  }

  consumeSteers(id: TurnId): Promise<boolean> {
    return this.requireSteerPort(id).consumeSteers(id);
  }

  trySeal(id: TurnId): Promise<boolean> {
    return this.requireSteerPort(id).trySeal(id);
  }

  started(id: TurnId): Promise<TurnStart> {
    const started = this.starts.find((turn) => turn.turnId === id);
    if (started !== undefined) return Promise.resolve(started);
    const waiter = deferred<TurnStart>();
    this.starters.set(id, waiter);
    return waiter.promise;
  }

  finish(id: TurnId, finish: TurnFinish): void {
    const run = this.runs.get(id);
    if (run === undefined) throw new Error(`Turn 未启动：${id}`);
    run.resolve(finish);
  }

  private requireSteerPort(id: TurnId): TurnSteerPort {
    const port = this.steerPorts.get(id);
    if (port === undefined) throw new Error(`Turn 未提供 steer 端口：${id}`);
    return port;
  }
}

class FakeCompactor implements SessionCompactor {
  readonly requests: SessionCompactionRequest[] = [];
  private readonly runs = new Map<string, Deferred<ManualCompactionResult>>();
  private readonly starters = new Map<string, Deferred<SessionCompactionRequest>>();

  compact(
    request: SessionCompactionRequest,
    _signal: AbortSignal,
  ): Promise<ManualCompactionResult> {
    this.requests.push(request);
    const run = deferred<ManualCompactionResult>();
    this.runs.set(request.operationId, run);
    this.starters.get(request.operationId)?.resolve(request);
    return run.promise;
  }

  started(operationId: string): Promise<SessionCompactionRequest> {
    const started = this.requests.find((request) => request.operationId === operationId);
    if (started !== undefined) return Promise.resolve(started);
    const waiter = deferred<SessionCompactionRequest>();
    this.starters.set(operationId, waiter);
    return waiter.promise;
  }

  finish(operationId: string, result: ManualCompactionResult): void {
    const run = this.runs.get(operationId);
    if (run === undefined) throw new Error(`压缩未启动：${operationId}`);
    run.resolve(result);
  }
}

async function createScheduler(compactor?: SessionCompactor) {
  const { store, items, inbox } = await createSessionFixture();
  const recorder = new SessionItemRecorder({
    items,
    store,
    frames: new SessionFrameBus(),
  });
  const executor = new FakeTurnExecutor();
  const scheduler = await TurnScheduler.create({
    sessionId: TEST_SESSION_ID,
    items,
    recorder,
    executor,
    inbox,
    defaults: { agentId: "general", source: "user" },
    ...(compactor === undefined ? {} : { compactor }),
    createTurnId: () => TEST_TURN_ID_2,
    createOperationId: () => "generated-operation",
    createMessageId: () => "assistant-message",
  });
  return { store, items, inbox, recorder, executor, scheduler };
}

function submitUser(scheduler: TurnScheduler, messageId: string) {
  return scheduler.submit({
    sessionId: TEST_SESSION_ID,
    source: "user",
    agentId: "general",
    input: userMessage(messageId),
    runtime: TEST_TURN_RUNTIME,
  });
}

function submitWithDelivery(
  scheduler: TurnScheduler,
  messageId: string,
  delivery: "steer" | "queue",
) {
  return scheduler.submit({
    sessionId: TEST_SESSION_ID,
    source: "user",
    agentId: "general",
    input: userMessage(messageId),
    delivery,
    runtime: TEST_TURN_RUNTIME,
  });
}

/** 直接写一条用户条目，模拟上一进程留下的排队 Turn。 */
async function appendQueuedTurn(
  items: SessionItemStore,
  turnId: string,
  messageId: string,
): Promise<void> {
  await items.appendItems(TEST_SESSION_ID, [
    {
      itemId: messageId,
      status: "complete",
      createdAt: "2026-11-23T10:00:00.000Z",
      turnId,
      payload: { kind: "user", text: "hello", images: [] },
    },
  ]);
}

describe("TurnScheduler", () => {
  it("starts the first submitted turn and queues the next in FIFO order", async () => {
    const { scheduler, executor } = await createScheduler();

    await expect(submitUser(scheduler, "turn-1")).resolves.toEqual({
      status: "started",
      turnId: TEST_TURN_ID,
      messageId: "assistant-message",
      position: 0,
    });
    await expect(submitUser(scheduler, "turn-2")).resolves.toEqual({
      status: "queued",
      turnId: TEST_TURN_ID_2,
      position: 1,
    });

    expect(scheduler.snapshot()).toMatchObject({
      activeTurnId: TEST_TURN_ID,
      queue: [TEST_TURN_ID_2],
    });
    await executor.started(TEST_TURN_ID);
    expect(executor.starts.map((turn) => turn.turnId)).toEqual([TEST_TURN_ID]);
  });

  it("starts the next queued turn only after the active turn completes", async () => {
    const { scheduler, executor, items } = await createScheduler();
    await submitUser(scheduler, "turn-1");
    await submitUser(scheduler, "turn-2");

    executor.finish(TEST_TURN_ID, {
      turnId: TEST_TURN_ID,
      outcome: "completed",
      reason: "completed",
    });
    await executor.started(TEST_TURN_ID_2);

    expect(scheduler.snapshot().turns[0]).toMatchObject({ status: "completed" });
    expect(scheduler.snapshot().turns[1]).toMatchObject({ status: "running" });

    executor.finish(TEST_TURN_ID_2, {
      turnId: TEST_TURN_ID_2,
      outcome: "completed",
      reason: "completed",
    });
    await scheduler.waitForIdle();

    expect(scheduler.snapshot().activeTurnId).toBeUndefined();
    expect(scheduler.snapshot().queue).toEqual([]);
    const closeItems = (await items.readItems(TEST_SESSION_ID)).filter(
      (item) => item.payload.kind === "turn-end",
    );
    expect(closeItems.map((item) => item.itemId)).toEqual(["turn-1:end", "turn-2:end"]);
  });

  it("keeps the queue moving when a turn fails", async () => {
    const { scheduler, executor } = await createScheduler();
    await submitUser(scheduler, "turn-1");
    await submitUser(scheduler, "turn-2");

    executor.finish(TEST_TURN_ID, {
      turnId: TEST_TURN_ID,
      outcome: "failed",
      reason: "model-error",
    });
    await executor.started(TEST_TURN_ID_2);

    expect(scheduler.snapshot().turns[0]).toMatchObject({
      status: "failed",
      finishReason: "model-error",
    });

    executor.finish(TEST_TURN_ID_2, {
      turnId: TEST_TURN_ID_2,
      outcome: "completed",
      reason: "completed",
    });
    await scheduler.waitForIdle();
  });

  it("cancels a queued turn without interrupting the active turn", async () => {
    const { scheduler, executor, items } = await createScheduler();
    await submitUser(scheduler, "turn-1");
    await submitUser(scheduler, "turn-2");

    await scheduler.cancel(TEST_TURN_ID_2);

    expect(scheduler.snapshot().queue).toEqual([]);
    expect(scheduler.snapshot().activeTurnId).toBe(TEST_TURN_ID);
    expect(scheduler.snapshot().turns[1]).toMatchObject({
      status: "aborted",
      finishReason: "cancelled",
    });
    const cancelled = (await items.readItems(TEST_SESSION_ID)).find(
      (item) => item.itemId === "turn-2:end",
    );
    expect(cancelled?.status).toBe("interrupted");

    executor.finish(TEST_TURN_ID, {
      turnId: TEST_TURN_ID,
      outcome: "completed",
      reason: "completed",
    });
    await scheduler.waitForIdle();
  });

  it("aborts the active turn and starts the next queued turn", async () => {
    const { scheduler, executor } = await createScheduler();
    await submitUser(scheduler, "turn-1");
    await submitUser(scheduler, "turn-2");

    await scheduler.cancel(TEST_TURN_ID);
    await executor.started(TEST_TURN_ID_2);

    expect(scheduler.snapshot().turns[0]).toMatchObject({ status: "aborted" });
    expect(scheduler.snapshot().turns[1]).toMatchObject({ status: "running" });

    executor.finish(TEST_TURN_ID_2, {
      turnId: TEST_TURN_ID_2,
      outcome: "completed",
      reason: "completed",
    });
    await scheduler.waitForIdle();
  });

  it("cancels queued turns when cancelling the active turn requests it", async () => {
    const { scheduler } = await createScheduler();
    await submitUser(scheduler, "turn-1");
    await submitUser(scheduler, "turn-2");

    await scheduler.cancel(TEST_TURN_ID, { cancelQueued: true });
    await scheduler.waitForIdle();

    expect(scheduler.snapshot().turns).toMatchObject([
      { status: "aborted" },
      { status: "aborted" },
    ]);
    expect(scheduler.snapshot().queue).toEqual([]);
  });

  it("runs a requested compaction after the active turn and before the next queued turn", async () => {
    const compactor = new FakeCompactor();
    const { scheduler, executor } = await createScheduler(compactor);
    await submitUser(scheduler, "turn-1");
    await submitUser(scheduler, "turn-2");

    const compaction = scheduler.requestCompaction({ operationId: "operation-1" });
    executor.finish(TEST_TURN_ID, {
      turnId: TEST_TURN_ID,
      outcome: "completed",
      reason: "completed",
    });
    await compactor.started("operation-1");

    expect(executor.starts.map((turn) => turn.turnId)).toEqual([TEST_TURN_ID]);
    expect(scheduler.snapshot().queue).toEqual([TEST_TURN_ID_2]);

    compactor.finish("operation-1", { status: "compacted" });
    await executor.started(TEST_TURN_ID_2);
    await expect(compaction).resolves.toEqual({ status: "compacted" });

    executor.finish(TEST_TURN_ID_2, {
      turnId: TEST_TURN_ID_2,
      outcome: "completed",
      reason: "completed",
    });
    await scheduler.waitForIdle();
  });

  it("runs manual compaction without creating a turn", async () => {
    const compactor = new FakeCompactor();
    const { scheduler } = await createScheduler(compactor);

    const compaction = scheduler.requestCompaction({ operationId: "operation-1" });
    await compactor.started("operation-1");
    expect(scheduler.snapshot().turns).toEqual([]);

    compactor.finish("operation-1", { status: "compacted" });
    await expect(compaction).resolves.toEqual({ status: "compacted" });
    await scheduler.waitForIdle();
    expect(scheduler.snapshot().turns).toEqual([]);
  });

  it("cancels a manual compaction when the host signal aborts", async () => {
    const compactor: SessionCompactor = {
      compact: (_request, signal) =>
        new Promise((resolve) => {
          if (signal.aborted) {
            resolve({ status: "failed", errorText: "已取消" });
            return;
          }
          signal.addEventListener(
            "abort",
            () => resolve({ status: "failed", errorText: "已取消" }),
            {
              once: true,
            },
          );
        }),
    };
    const { scheduler } = await createScheduler(compactor);
    const controller = new AbortController();

    const compaction = scheduler.requestCompaction({
      operationId: "operation-1",
      signal: controller.signal,
    });
    controller.abort();

    await expect(compaction).resolves.toEqual({ status: "failed", errorText: "已取消" });
    await scheduler.waitForIdle();
  });

  it("resumes queued turns from the item store", async () => {
    const { store, items, inbox } = await createSessionFixture();
    await appendQueuedTurn(items, "turn-1", "turn-1");
    await appendQueuedTurn(items, "turn-2", "turn-2");
    const recorder = new SessionItemRecorder({ items, store, frames: new SessionFrameBus() });
    const executor = new FakeTurnExecutor();
    const scheduler = await TurnScheduler.create({
      sessionId: TEST_SESSION_ID,
      items,
      recorder,
      executor,
      inbox,
      defaults: { agentId: "general", source: "user" },
    });

    expect(executor.starts).toEqual([]);
    expect(scheduler.snapshot().queue).toEqual([TEST_TURN_ID, TEST_TURN_ID_2]);
    await scheduler.resume(TEST_TURN_RUNTIME);
    await executor.started(TEST_TURN_ID);

    expect(executor.runtimes).toEqual([TEST_TURN_RUNTIME]);
    expect(scheduler.snapshot().queue).toEqual([TEST_TURN_ID_2]);
    expect(executor.starts[0]?.input?.id).toBe("turn-1");
  });

  it("resolves waits for a terminal turn rebuilt from items", async () => {
    const { store, items, inbox } = await createSessionFixture();
    await items.appendItems(TEST_SESSION_ID, [
      {
        itemId: "message-1",
        status: "complete",
        createdAt: "2026-11-23T10:00:00.000Z",
        turnId: TEST_TURN_ID,
        payload: { kind: "user", text: "hello", images: [] },
      },
      {
        itemId: "text-1",
        status: "complete",
        createdAt: "2026-11-23T10:00:01.000Z",
        turnId: TEST_TURN_ID,
        messageId: "assistant-1",
        authorAgentId: "general",
        payload: { kind: "text", text: "答" },
      },
      {
        itemId: "turn-1:end",
        status: "failed",
        createdAt: "2026-11-23T10:00:02.000Z",
        turnId: TEST_TURN_ID,
        payload: {
          kind: "turn-end",
          reason: "interrupted",
          stepCount: 1,
          toolCalls: 0,
          errorText: "中断",
        },
      },
    ]);
    const recorder = new SessionItemRecorder({ items, store, frames: new SessionFrameBus() });
    const scheduler = await TurnScheduler.create({
      sessionId: TEST_SESSION_ID,
      items,
      recorder,
      executor: new FakeTurnExecutor(),
      inbox,
      defaults: { agentId: "general", source: "user" },
    });

    await expect(scheduler.waitForTurn(TEST_TURN_ID)).resolves.toEqual({
      messageId: "assistant-1",
      outcome: "failed",
      errorText: "中断",
    });
    await expect(scheduler.waitForTurnStart(TEST_TURN_ID)).resolves.toBe("assistant-1");
  });

  it("resolves a cancelled queued turn without waiting for a scheduler that will never start it", async () => {
    const { store, items, inbox } = await createSessionFixture();
    await appendQueuedTurn(items, "turn-2", "turn-2");
    await items.finishTurn(TEST_SESSION_ID, "turn-2", {
      itemId: "turn-2:end",
      status: "interrupted",
      createdAt: "2026-11-23T10:00:01.000Z",
      turnId: "turn-2",
      payload: {
        kind: "turn-end",
        reason: "cancelled",
        stepCount: 0,
        toolCalls: 0,
        interruption: { reason: "cancelled", at: "2026-11-23T10:00:01.000Z" },
      },
    });
    const recorder = new SessionItemRecorder({ items, store, frames: new SessionFrameBus() });
    const scheduler = await TurnScheduler.create({
      sessionId: TEST_SESSION_ID,
      items,
      recorder,
      executor: new FakeTurnExecutor(),
      inbox,
      defaults: { agentId: "general", source: "user" },
    });

    await expect(scheduler.waitForTurn(TEST_TURN_ID_2)).resolves.toEqual({ outcome: "aborted" });
    await expect(scheduler.waitForTurnStart(TEST_TURN_ID_2)).rejects.toThrow(
      "Turn 已结束且没有 assistant 消息",
    );
  });

  it("refuses to start unrecovered queued turns without a runtime", async () => {
    const { store, items, inbox } = await createSessionFixture();
    await appendQueuedTurn(items, "turn-1", "turn-1");
    const recorder = new SessionItemRecorder({ items, store, frames: new SessionFrameBus() });
    const executor = new FakeTurnExecutor();
    const scheduler = await TurnScheduler.create({
      sessionId: TEST_SESSION_ID,
      items,
      recorder,
      executor,
      inbox,
      defaults: { agentId: "general", source: "user" },
    });

    await expect(submitUser(scheduler, "turn-2")).rejects.toThrow("queued Turn 缺少运行时上下文");
    expect(executor.starts).toEqual([]);
  });

  it("does not retry a running turn that was already producing content before resume", async () => {
    const { store, items, inbox } = await createSessionFixture();
    await appendQueuedTurn(items, "turn-1", "turn-1");
    await items.beginTurn(TEST_SESSION_ID, "turn-1");
    await items.appendItems(TEST_SESSION_ID, [
      {
        itemId: "text-1",
        status: "complete",
        createdAt: "2026-11-23T10:00:01.000Z",
        turnId: "turn-1",
        messageId: "assistant-1",
        authorAgentId: "general",
        payload: { kind: "text", text: "已生成" },
      },
    ]);
    await appendQueuedTurn(items, "turn-2", "turn-2");
    const recorder = new SessionItemRecorder({ items, store, frames: new SessionFrameBus() });
    const executor = new FakeTurnExecutor();
    const scheduler = await TurnScheduler.create({
      sessionId: TEST_SESSION_ID,
      items,
      recorder,
      executor,
      inbox,
      defaults: { agentId: "general", source: "user" },
    });

    await scheduler.resume(TEST_TURN_RUNTIME);

    expect(executor.starts).toEqual([]);
    expect(scheduler.snapshot().activeTurnId).toBe(TEST_TURN_ID);
    expect(scheduler.snapshot().queue).toEqual([TEST_TURN_ID_2]);
  });

  it("admits a steer into the active turn without creating a turn", async () => {
    const { scheduler, inbox, executor } = await createScheduler();
    await submitUser(scheduler, "turn-1");
    await executor.started(TEST_TURN_ID);

    await expect(submitWithDelivery(scheduler, "steer-1", "steer")).resolves.toEqual({
      status: "steered",
      turnId: TEST_TURN_ID,
      messageId: expect.any(String),
      position: 0,
    });

    expect(scheduler.snapshot().turns.map((turn) => turn.turnId)).toEqual([TEST_TURN_ID]);
    expect(scheduler.snapshot().queue).toEqual([]);
    await expect(inbox.list(TEST_SESSION_ID)).resolves.toMatchObject([
      { inputId: "steer-1", delivery: "steer", turnId: TEST_TURN_ID },
    ]);
  });

  it("starts a normal turn when a steer arrives while idle", async () => {
    const { scheduler, inbox, executor } = await createScheduler();

    await expect(submitWithDelivery(scheduler, "turn-1", "steer")).resolves.toMatchObject({
      status: "started",
      turnId: TEST_TURN_ID,
    });
    await executor.started(TEST_TURN_ID);
    await expect(inbox.list(TEST_SESSION_ID)).resolves.toEqual([]);
  });

  it("queues through the inbox and starts the queued input after the active turn", async () => {
    const { scheduler, inbox, executor } = await createScheduler();
    await submitUser(scheduler, "turn-1");
    await executor.started(TEST_TURN_ID);

    await expect(submitWithDelivery(scheduler, "turn-2", "queue")).resolves.toEqual({
      status: "queued",
      turnId: TEST_TURN_ID_2,
      position: 1,
    });
    expect(scheduler.snapshot().turns.map((turn) => turn.turnId)).toEqual([TEST_TURN_ID]);
    await expect(inbox.count(TEST_SESSION_ID, "queue")).resolves.toBe(1);

    executor.finish(TEST_TURN_ID, {
      turnId: TEST_TURN_ID,
      outcome: "completed",
      reason: "completed",
    });
    const started = await executor.started(TEST_TURN_ID_2);

    expect(started.input?.id).toBe("turn-2");
    await expect(inbox.list(TEST_SESSION_ID)).resolves.toEqual([]);

    executor.finish(TEST_TURN_ID_2, {
      turnId: TEST_TURN_ID_2,
      outcome: "completed",
      reason: "completed",
    });
    await scheduler.waitForIdle();
  });

  it("promotes an undelivered steer to a new turn when the turn closes abnormally", async () => {
    const { scheduler, inbox, executor } = await createScheduler();
    await submitUser(scheduler, "turn-1");
    await executor.started(TEST_TURN_ID);
    await submitWithDelivery(scheduler, "turn-2", "steer");

    // 异常收口（执行器没能走到收口闸门）：在 idle 边界立即改挂为新 Turn 并启动，
    // 不把已接纳的输入留给下一次进程启动。
    executor.finish(TEST_TURN_ID, {
      turnId: TEST_TURN_ID,
      outcome: "failed",
      reason: "unknown",
    });
    const promoted = await executor.started(turnId("turn-2"));

    expect(promoted.input?.id).toBe("turn-2");
    expect(executor.starts.map((turn) => turn.turnId)).toEqual([TEST_TURN_ID, turnId("turn-2")]);
    await expect(inbox.list(TEST_SESSION_ID)).resolves.toEqual([]);

    executor.finish(turnId("turn-2"), {
      turnId: turnId("turn-2"),
      outcome: "completed",
      reason: "completed",
    });
    await scheduler.waitForIdle();
  });

  it("keeps the turn open through the seal gate while steers are pending", async () => {
    const { scheduler, inbox, executor } = await createScheduler();
    await submitUser(scheduler, "turn-1");
    await executor.started(TEST_TURN_ID);
    await submitWithDelivery(scheduler, "turn-2", "steer");

    await expect(executor.trySeal(TEST_TURN_ID)).resolves.toBe(false);
    await expect(executor.consumeSteers(TEST_TURN_ID)).resolves.toBe(true);
    await expect(executor.trySeal(TEST_TURN_ID)).resolves.toBe(true);

    // 封闭后到达的 steer 不再插入，也不再被改写成 queue 行；按提交创建新 Turn。
    await expect(submitWithDelivery(scheduler, "turn-3", "steer")).resolves.toEqual({
      status: "queued",
      turnId: turnId("turn-3"),
      position: 1,
    });
    expect(scheduler.snapshot().turns).toMatchObject([
      { turnId: TEST_TURN_ID, status: "running" },
      { turnId: turnId("turn-3"), status: "queued" },
    ]);
    await expect(inbox.list(TEST_SESSION_ID)).resolves.toEqual([]);

    executor.finish(TEST_TURN_ID, {
      turnId: TEST_TURN_ID,
      outcome: "completed",
      reason: "completed",
    });
    const next = await executor.started(turnId("turn-3"));
    expect(next.input?.id).toBe("turn-3");

    executor.finish(turnId("turn-3"), {
      turnId: turnId("turn-3"),
      outcome: "completed",
      reason: "completed",
    });
    await scheduler.waitForIdle();
  });

  it("drops every pending input when the active turn is cancelled", async () => {
    const { scheduler, inbox, executor } = await createScheduler();
    await submitUser(scheduler, "turn-1");
    await executor.started(TEST_TURN_ID);
    await submitWithDelivery(scheduler, "steer-1", "steer");
    await submitWithDelivery(scheduler, "turn-2", "queue");

    await scheduler.cancel(TEST_TURN_ID);
    await scheduler.waitForIdle();

    await expect(inbox.list(TEST_SESSION_ID)).resolves.toEqual([]);
    expect(scheduler.snapshot().turns).toMatchObject([{ turnId: TEST_TURN_ID, status: "aborted" }]);
    expect(executor.starts.map((turn) => turn.turnId)).toEqual([TEST_TURN_ID]);
  });

  it("drops an already delivered steer on recovery instead of starting it twice", async () => {
    const { store, items, inbox } = await createSessionFixture();
    await appendQueuedTurn(items, TEST_TURN_ID, "turn-1");
    await items.beginTurn(TEST_SESSION_ID, TEST_TURN_ID);
    // 模拟崩溃窗口：steer 已写成 user 条目，但收件箱行还没来得及确认删除。
    await items.appendItems(TEST_SESSION_ID, [
      {
        itemId: "steer-1",
        status: "complete",
        createdAt: "2026-11-23T10:00:01.000Z",
        turnId: TEST_TURN_ID,
        payload: { kind: "user", text: "已投递", images: [] },
      },
    ]);
    await items.finishTurn(TEST_SESSION_ID, TEST_TURN_ID, {
      itemId: "turn-1:end",
      status: "interrupted",
      createdAt: "2026-11-23T10:00:02.000Z",
      turnId: TEST_TURN_ID,
      payload: {
        kind: "turn-end",
        reason: "interrupted",
        stepCount: 1,
        toolCalls: 0,
        interruption: { reason: "cancelled", at: "2026-11-23T10:00:02.000Z" },
      },
    });
    await inbox.admit({
      inputId: "steer-1",
      sessionId: TEST_SESSION_ID,
      delivery: "steer",
      turnId: TEST_TURN_ID,
      text: "已投递",
      images: [],
      createdAt: "2026-11-23T10:00:01.000Z",
    });
    await inbox.admit({
      inputId: "steer-2",
      sessionId: TEST_SESSION_ID,
      delivery: "steer",
      turnId: TEST_TURN_ID,
      text: "未投递",
      images: [],
      createdAt: "2026-11-23T10:00:01.500Z",
    });
    const recorder = new SessionItemRecorder({ items, store, frames: new SessionFrameBus() });
    const executor = new FakeTurnExecutor();
    const scheduler = await TurnScheduler.create({
      sessionId: TEST_SESSION_ID,
      items,
      recorder,
      executor,
      inbox,
      defaults: { agentId: "general", source: "user" },
      createTurnId: () => TEST_TURN_ID_2,
      createMessageId: () => "assistant-message",
    });

    await scheduler.resume(TEST_TURN_RUNTIME);

    const recovered = await executor.started(turnId("steer-2"));
    expect(recovered.input?.id).toBe("steer-2");
    await expect(inbox.list(TEST_SESSION_ID)).resolves.toEqual([]);
    // 已投递的 steer-1 没有被当成新 Turn 再跑一次。
    expect(executor.starts.map((turn) => turn.turnId)).toEqual([turnId("steer-2")]);

    executor.finish(turnId("steer-2"), {
      turnId: turnId("steer-2"),
      outcome: "completed",
      reason: "completed",
    });
    await scheduler.waitForIdle();
  });

  it("cancels a queued inbox input by its message id", async () => {
    const { scheduler, inbox, executor } = await createScheduler();
    await submitUser(scheduler, "turn-1");
    await executor.started(TEST_TURN_ID);
    await submitWithDelivery(scheduler, "turn-2", "queue");

    const waiting = scheduler.waitForTurnStart(TEST_TURN_ID_2);
    await scheduler.cancel(TEST_TURN_ID_2);

    await expect(waiting).rejects.toThrow("Turn 已结束且没有 assistant 消息");
    await expect(inbox.list(TEST_SESSION_ID)).resolves.toEqual([]);
    await expect(scheduler.waitForTurn(TEST_TURN_ID_2)).resolves.toEqual({ outcome: "aborted" });

    executor.finish(TEST_TURN_ID, {
      turnId: TEST_TURN_ID,
      outcome: "completed",
      reason: "completed",
    });
    await scheduler.waitForIdle();
  });
});
