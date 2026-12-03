/** 每会话串行 Turn 调度：只写 Turn 边界条目，不执行模型、工具或压缩。 */
import { randomUUID } from "node:crypto";
import type {
  ManualCompactionResult,
  PendingInput,
  TurnOutcome,
  TurnSource,
  TurnStatus,
} from "@answra/shared/schema";
import type { SessionItemStore } from "../transcript/itemStore";
import type {
  CancelTurnOptions,
  SessionCompactionRequest,
  SessionCompactor,
  SessionId,
  SessionProjection,
  TurnExecutor,
  TurnFinish,
  TurnId,
  TurnProjection,
  TurnRecorder,
  TurnRunContext,
  TurnStart,
  TurnSubmission,
  TurnSubmissionResult,
} from "./contracts";
import { turnId } from "./contracts";
import { isQueueCandidate, pendingInputMessage } from "./inbox";
import type { SessionInboxStore } from "./inboxStore";
import { sessionErrorText } from "./sessionErrorText";
import { projectSessionTurns, type SessionTurnDefaults } from "./sessionTurns";

const STARTED_POSITION = 0;
const FIRST_QUEUED_POSITION = 1;

export interface TurnSchedulerOptions {
  sessionId: SessionId;
  items: SessionItemStore;
  recorder: TurnRecorder;
  executor: TurnExecutor;
  /** 未投递输入（steer / queue）；Turn 收口后由 Scheduler 消费 queue。 */
  inbox: SessionInboxStore;
  compactor?: SessionCompactor;
  /** 条目里没有 Bot 身份与 Turn 来源；恢复 queued Turn 时由此补齐。 */
  defaults: SessionTurnDefaults;
  createTurnId?: () => TurnId;
  createOperationId?: () => string;
  /** assistant 消息 id 由 transcript 宿主提供；Scheduler 只负责分配首条。 */
  createMessageId?: () => string;
  now?: () => Date;
}

export interface ManualCompactionRequest {
  operationId?: string;
  instructions?: string;
  /** 宿主取消信号；与调度器内部中止合并，压缩会真正中断而不是事后检查。 */
  signal?: AbortSignal;
}

interface QueuedTurn {
  start: TurnStart;
  /** 从条目恢复的 queued Turn 没有原提交上下文；resume 必须重新注入，否则 fail-closed。 */
  runtime?: TurnRunContext;
}

interface ActiveTurn {
  start: TurnStart;
  runtime: TurnRunContext;
  controller: AbortController;
  cancelRequested: boolean;
}

interface PendingCompaction {
  request: SessionCompactionRequest;
  controller: AbortController;
  /** 内部中止与宿主取消合并后的信号。 */
  signal: AbortSignal;
  resolve: (result: ManualCompactionResult) => void;
  reject: (error: unknown) => void;
}

export class TurnScheduler {
  private readonly sessionId: SessionId;
  private readonly items: SessionItemStore;
  private readonly recorder: TurnRecorder;
  private readonly executor: TurnExecutor;
  private readonly inbox: SessionInboxStore;
  private readonly compactor?: SessionCompactor;
  private readonly defaults: SessionTurnDefaults;
  private readonly createTurnId: () => TurnId;
  private readonly createOperationId: () => string;
  private readonly createMessageId: () => string;
  private readonly now: () => Date;
  private turns: TurnProjection[];
  private sequence: number;
  private readonly queue: TurnId[] = [];
  private activeTurnId?: TurnId;
  private readonly queued = new Map<TurnId, QueuedTurn>();
  /** 收件箱 queue 行启动新 Turn 时需要提交上下文；重启后由 resume 重新注入。 */
  private readonly pendingRuntimes = new Map<
    string,
    { runtime: TurnRunContext; source: TurnSource; agentId: string }
  >();
  private active?: ActiveTurn;
  private maintenance?: PendingCompaction;
  private readonly maintenanceQueue: PendingCompaction[] = [];
  private mutation = Promise.resolve();
  private readonly idleWaiters: Array<() => void> = [];
  private readonly turnStartWaiters = new Map<
    TurnId,
    Array<{ resolve: (messageId: string) => void; reject: (error: Error) => void }>
  >();
  private readonly turnFinishWaiters = new Map<TurnId, Array<(outcome: TurnOutcome) => void>>();
  private readonly finishedTurns = new Map<
    TurnId,
    { messageId?: string; outcome: TurnOutcome; errorText?: string }
  >();

  private constructor(
    options: TurnSchedulerOptions,
    projection: {
      turns: readonly TurnProjection[];
      sequence: number;
      activeTurnId?: TurnId;
    },
  ) {
    this.sessionId = options.sessionId;
    this.items = options.items;
    this.recorder = options.recorder;
    this.executor = options.executor;
    this.inbox = options.inbox;
    this.compactor = options.compactor;
    this.defaults = options.defaults;
    this.createTurnId = options.createTurnId ?? (() => turnId(randomUUID()));
    this.createOperationId = options.createOperationId ?? randomUUID;
    this.createMessageId = options.createMessageId ?? randomUUID;
    this.now = options.now ?? (() => new Date());
    this.turns = [...projection.turns];
    this.sequence = projection.sequence;
    // 恢复投影里仍标为 running 的 Turn 没有本进程执行器：不能再启动排队 Turn，
    // 否则两个 Turn 会同时写同一会话。
    this.activeTurnId = projection.activeTurnId;
    this.hydrateQueued();
  }

  static async create(options: TurnSchedulerOptions): Promise<TurnScheduler> {
    const items = await options.items.readItems(options.sessionId);
    const cursor = await options.items.readCursor(options.sessionId);
    const projection = projectSessionTurns(options.sessionId, items, {
      ...(cursor?.openTurnId === undefined ? {} : { openTurnId: cursor.openTurnId }),
      defaults: options.defaults,
    });
    return new TurnScheduler(options, projection);
  }

  async submit(submission: TurnSubmission): Promise<TurnSubmissionResult> {
    if (submission.sessionId !== this.sessionId) {
      throw new Error(`Turn 提交的 session 不匹配：${submission.sessionId}`);
    }
    return this.mutate(async () => {
      // 只有真正活动的 Turn 才能接收 steer/queue；空闲时按普通提交创建 Turn。
      if (submission.delivery === "steer" && this.active !== undefined) {
        return this.admitSteer(submission, this.active);
      }
      if (submission.delivery === "queue" && this.active !== undefined) {
        return this.admitQueue(submission);
      }
      return this.createTurn(submission);
    });
  }

  private async createTurn(submission: TurnSubmission): Promise<TurnSubmissionResult> {
    const assignedTurnId = this.resolveTurnId(submission);
    this.assertQueuedRuntime();
    if (this.turns.some((turn) => turn.turnId === assignedTurnId)) {
      throw new Error(`Turn 已存在：${assignedTurnId}`);
    }
    const start = this.startFromSubmission(submission, assignedTurnId);
    // 提交即落库：排队消息因此能在崩溃后存活，也才有「有 turn_id、无 turn-end」这条判据。
    if (submission.input !== undefined) {
      await this.recorder.recordUserMessage(this.sessionId, submission.input, assignedTurnId);
    }
    this.turns.push(turnProjectionOf(start, "queued", this.now().toISOString()));
    this.queue.push(assignedTurnId);
    this.queued.set(assignedTurnId, { start, runtime: submission.runtime });
    await this.scheduleNext();
    const position = this.positionOf(assignedTurnId);
    return {
      status: position === STARTED_POSITION ? "started" : "queued",
      turnId: assignedTurnId,
      messageId: start.messageId,
      position,
    };
  }

  private async admitSteer(
    submission: TurnSubmission,
    active: ActiveTurn,
  ): Promise<TurnSubmissionResult> {
    if (active.cancelRequested) throw new Error("当前 Turn 正在取消，不再接受插入");
    const input = submission.input;
    if (input === undefined) throw new Error("steer 缺少用户输入");
    await this.inbox.admit({
      inputId: input.id,
      sessionId: this.sessionId,
      delivery: "steer",
      turnId: active.start.turnId,
      text: input.text,
      images: input.images.map((image) => ({ ...image })),
      createdAt: this.now().toISOString(),
    });
    return {
      status: "steered",
      turnId: active.start.turnId,
      messageId: active.start.messageId,
      position: STARTED_POSITION,
    };
  }

  private async admitQueue(submission: TurnSubmission): Promise<TurnSubmissionResult> {
    const input = submission.input;
    if (input === undefined) throw new Error("排队输入缺少用户输入");
    const pending = await this.inbox.admit({
      inputId: input.id,
      sessionId: this.sessionId,
      delivery: "queue",
      text: input.text,
      images: input.images.map((image) => ({ ...image })),
      createdAt: this.now().toISOString(),
    });
    this.pendingRuntimes.set(pending.inputId, {
      runtime: submission.runtime,
      source: submission.source,
      agentId: submission.agentId,
    });
    const queued = (await this.inbox.list(this.sessionId)).filter(isQueueCandidate);
    const index = queued.findIndex((item) => item.inputId === pending.inputId);
    return {
      status: "queued",
      turnId: turnId(pending.inputId),
      position: this.queue.length + index + FIRST_QUEUED_POSITION,
    };
  }

  async cancel(target: TurnId, options: CancelTurnOptions = {}): Promise<void> {
    await this.mutate(async () => {
      const pending = (await this.inbox.list(this.sessionId)).find(
        (item) => item.delivery === "queue" && item.inputId === target,
      );
      if (pending !== undefined) {
        await this.inbox.cancel(this.sessionId, pending.inputId);
        this.pendingRuntimes.delete(pending.inputId);
        this.recordTurnFinished(target, undefined, "aborted");
        return;
      }
      if (this.queued.has(target)) {
        await this.cancelQueuedTurns(options.cancelQueued === true ? undefined : target);
        await this.scheduleNext();
        return;
      }
      if (this.active?.start.turnId === target) {
        this.active.cancelRequested = true;
        // 取消活动 Turn 时，所有未投递输入（steer + queue）一起丢弃，transcript 不留痕。
        const dropped = (await this.inbox.list(this.sessionId)).filter(isQueueCandidate);
        await this.inbox.cancelAll(this.sessionId);
        this.pendingRuntimes.clear();
        for (const item of dropped)
          this.recordTurnFinished(turnId(item.inputId), undefined, "aborted");
        if (options.cancelQueued === true) await this.cancelQueuedTurns();
        this.active.controller.abort();
        return;
      }
      if (this.activeTurnId === target) {
        throw new Error(`Turn 正在恢复，当前 Scheduler 无法取消：${target}`);
      }
      throw new Error(`Turn 不存在或已结束：${target}`);
    });
  }

  async requestCompaction(request: ManualCompactionRequest = {}): Promise<ManualCompactionResult> {
    if (this.compactor === undefined) throw new Error("未配置压缩执行器");
    let resolve!: (result: ManualCompactionResult) => void;
    let reject!: (error: unknown) => void;
    const result = new Promise<ManualCompactionResult>((resolveResult, rejectResult) => {
      resolve = resolveResult;
      reject = rejectResult;
    });
    const job = this.createCompactionJob(request, resolve, reject);
    await this.mutate(async () => {
      this.maintenanceQueue.push(job);
      await this.scheduleNext();
    });
    return result;
  }

  async resume(runtime: TurnRunContext): Promise<void> {
    await this.mutate(async () => {
      this.hydrateQueued(runtime);
      await this.resumeInbox(runtime);
      await this.scheduleNext();
    });
  }

  snapshot(): SessionProjection {
    return {
      sessionId: this.sessionId,
      sequence: this.sequence,
      turns: this.turns,
      queue: this.queue,
      ...(this.activeTurnId === undefined ? {} : { activeTurnId: this.activeTurnId }),
    };
  }

  /** 宿主退出：显式 abort 活动 Turn/压缩，并把排队 Turn 标成终止，避免等待方挂起。 */
  dispose(): void {
    void this.mutate(async () => {
      if (this.active !== undefined) this.active.controller.abort();
      // 正常退出不是崩溃：未投递输入不留给下次启动续跑，避免退出后又偷偷开始新一轮。
      const dropped = (await this.inbox.list(this.sessionId)).filter(isQueueCandidate);
      await this.inbox.cancelAll(this.sessionId);
      this.pendingRuntimes.clear();
      for (const item of dropped)
        this.recordTurnFinished(turnId(item.inputId), undefined, "aborted");
      this.maintenance?.controller.abort();
      for (const queued of [...this.queued.values()]) {
        await this.cancelQueuedTurns(queued.start.turnId);
      }
      this.notifyIdle();
    });
  }

  /** 等待 Turn 真正开始；已结束的 Turn 也返回其首条 assistant 消息 id。 */
  waitForTurnStart(turnId: TurnId): Promise<string> {
    const finished = this.finishedTurns.get(turnId);
    if (finished !== undefined) {
      return finished.messageId === undefined
        ? Promise.reject(new Error(`Turn 已结束且没有 assistant 消息：${turnId}`))
        : Promise.resolve(finished.messageId);
    }
    if (this.active?.start.turnId === turnId) return Promise.resolve(this.active.start.messageId);
    const projected = this.turns.find((turn) => turn.turnId === turnId);
    if (projected !== undefined && isTerminalTurnStatus(projected.status)) {
      const messageId = projected.assistantMessageIds[0];
      return messageId === undefined
        ? Promise.reject(new Error(`Turn 已结束且没有 assistant 消息：${turnId}`))
        : Promise.resolve(messageId);
    }
    return new Promise((resolve, reject) => {
      const waiters = this.turnStartWaiters.get(turnId) ?? [];
      waiters.push({ resolve, reject });
      this.turnStartWaiters.set(turnId, waiters);
    });
  }

  /** 等待 Turn 结束；队列取消也返回终态，避免 IPC 等待方永久挂起。 */
  waitForTurn(
    turnId: TurnId,
  ): Promise<{ messageId?: string; outcome: TurnOutcome; errorText?: string }> {
    const finished = this.finishedTurns.get(turnId);
    if (finished !== undefined) return Promise.resolve(finished);
    const projected = this.turns.find((turn) => turn.turnId === turnId);
    // 终态 Turn 不应再注册一个永远不会触发的等待者。
    const projectedStatus = projected?.status;
    if (
      projected !== undefined &&
      projectedStatus !== undefined &&
      isTerminalTurnStatus(projectedStatus)
    ) {
      const messageId = projected.assistantMessageIds[0];
      return Promise.resolve({
        ...(messageId === undefined ? {} : { messageId }),
        outcome: projectedStatus,
        ...(projected.errorText === undefined ? {} : { errorText: projected.errorText }),
      });
    }
    return new Promise((resolve) => {
      const waiters = this.turnFinishWaiters.get(turnId) ?? [];
      waiters.push((finishOutcome) => {
        const finished = this.finishedTurns.get(turnId);
        resolve(finished ?? { outcome: finishOutcome, messageId: this.messageIdFor(turnId) });
      });
      this.turnFinishWaiters.set(turnId, waiters);
    });
  }

  messageIdFor(turnId: TurnId): string | undefined {
    if (this.active?.start.turnId === turnId) return this.active.start.messageId;
    const finished = this.finishedTurns.get(turnId);
    if (finished !== undefined) return finished.messageId;
    return this.turns.find((turn) => turn.turnId === turnId)?.assistantMessageIds[0];
  }

  position(turnId: TurnId): number | undefined {
    if (this.active?.start.turnId === turnId) return STARTED_POSITION;
    const index = this.queue.indexOf(turnId);
    return index < 0 ? undefined : index + FIRST_QUEUED_POSITION;
  }

  async queuedCount(): Promise<number> {
    return this.queued.size + (await this.inbox.count(this.sessionId, "queue"));
  }

  /** 仅取消排队 Turn；活动 Turn 由宿主退出屏障 abort。 */
  async cancelPending(): Promise<void> {
    await this.mutate(async () => {
      await this.cancelQueuedTurns();
    });
  }

  busy(): boolean {
    return this.isBusy();
  }

  waitForIdle(): Promise<void> {
    if (this.isIdle()) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private resolveTurnId(submission: TurnSubmission): TurnId {
    if (submission.source !== "user") return this.createTurnId();
    if (submission.input === undefined) throw new Error("用户 Turn 缺少输入消息");
    return turnId(submission.input.id);
  }

  private startFromSubmission(submission: TurnSubmission, assignedTurnId: TurnId): TurnStart {
    return {
      sessionId: this.sessionId,
      turnId: assignedTurnId,
      source: submission.source,
      agentId: submission.agentId,
      messageId: this.createMessageId(),
      ...(submission.input === undefined ? {} : { input: submission.input }),
    };
  }

  private startFromProjection(turn: TurnProjection): TurnStart {
    return {
      sessionId: this.sessionId,
      turnId: turn.turnId,
      source: turn.source,
      agentId: turn.agentId,
      messageId: this.createMessageId(),
      ...(turn.input === undefined ? {} : { input: turn.input }),
    };
  }

  private hydrateQueued(runtime?: TurnRunContext): void {
    for (const turn of this.turns) {
      if (turn.status !== "queued") continue;
      if (!this.queue.includes(turn.turnId)) this.queue.push(turn.turnId);
      const existing = this.queued.get(turn.turnId);
      if (existing !== undefined) {
        if (existing.runtime === undefined && runtime !== undefined) {
          this.queued.set(turn.turnId, { ...existing, runtime });
        }
        continue;
      }
      this.queued.set(turn.turnId, {
        start: this.startFromProjection(turn),
        ...(runtime === undefined ? {} : { runtime }),
      });
    }
  }

  private assertQueuedRuntime(): void {
    for (const [turnId, queued] of this.queued) {
      if (queued.runtime === undefined) {
        throw new Error(`queued Turn 缺少运行时上下文，请先 recover：${turnId}`);
      }
    }
  }

  /**
   * 启动恢复：没有任何 Turn 由本进程执行，未投递的 steer 已失去归属，
   * 统一降级为 queue；queue 行用宿主注入的运行时补齐，避免丢用户输入。
   *
   * 先核对 durable 条目：投递已经落库、只是没来得及确认删除的行属于已完成投递，
   * 直接删除，不能再降级成新 Turn，否则会把同一条消息投递两次。
   */
  private async resumeInbox(runtime: TurnRunContext): Promise<void> {
    const delivered = new Set(
      (await this.items.readItems(this.sessionId)).map((item) => item.itemId),
    );
    for (const item of await this.inbox.list(this.sessionId)) {
      if (delivered.has(item.inputId)) {
        await this.inbox.complete(this.sessionId, [item.inputId]);
        continue;
      }
      if (item.delivery === "steer") {
        await this.inbox.demoteSteer(this.sessionId, item.inputId);
      }
    }
    const queue = (await this.inbox.list(this.sessionId)).filter(isQueueCandidate);
    for (const item of queue) {
      if (this.pendingRuntimes.has(item.inputId)) continue;
      this.pendingRuntimes.set(item.inputId, {
        runtime,
        source: this.defaults.source,
        agentId: this.defaults.agentId,
      });
    }
  }

  private async scheduleNext(): Promise<void> {
    if (this.isBusy()) return;
    const compaction = this.maintenanceQueue.shift();
    if (compaction !== undefined) {
      this.maintenance = compaction;
      void this.executeCompaction(compaction);
      return;
    }
    const inboxTurn = await this.nextInboxTurn();
    if (inboxTurn !== undefined) {
      await this.startInboxTurn(inboxTurn);
      return;
    }
    const nextTurnId = this.queue[0];
    if (nextTurnId === undefined) {
      this.notifyIdle();
      return;
    }
    const queued = this.queued.get(nextTurnId);
    if (queued === undefined) throw new Error(`缺少 queued Turn 输入：${nextTurnId}`);
    if (queued.runtime === undefined) {
      throw new Error(`queued Turn 缺少运行时上下文，请先 recover：${nextTurnId}`);
    }
    await this.startTurn(queued.start, queued.runtime);
  }

  private async nextInboxTurn(): Promise<
    | {
        pending: PendingInput;
        runtime: TurnRunContext;
        source: TurnSource;
        agentId: string;
      }
    | undefined
  > {
    const queued = (await this.inbox.list(this.sessionId)).filter(isQueueCandidate);
    for (const pending of queued) {
      if (!this.pendingRuntimes.has(pending.inputId)) {
        throw new Error(`排队输入缺少运行时上下文，请先 recover：${pending.inputId}`);
      }
    }
    const pending = await this.inbox.peekQueue(this.sessionId);
    if (pending === undefined) return undefined;
    const meta = this.pendingRuntimes.get(pending.inputId);
    if (meta === undefined) throw new Error(`排队输入缺少运行时上下文：${pending.inputId}`);
    return { pending, ...meta };
  }

  private async startInboxTurn(turn: {
    pending: PendingInput;
    runtime: TurnRunContext;
    source: TurnSource;
    agentId: string;
  }): Promise<void> {
    const input = pendingInputMessage(turn.pending);
    const start: TurnStart = {
      sessionId: this.sessionId,
      turnId: turnId(turn.pending.inputId),
      source: turn.source,
      agentId: turn.agentId,
      messageId: this.createMessageId(),
      input,
    };
    if (this.turns.some((projected) => projected.turnId === start.turnId)) {
      throw new Error(`Turn 已存在：${start.turnId}`);
    }
    await this.recorder.recordUserMessage(this.sessionId, input, start.turnId);
    // 用户条目已 durable 落库，才从收件箱删除；写失败时 pending 保留给恢复重投。
    await this.inbox.complete(this.sessionId, [turn.pending.inputId]);
    this.pendingRuntimes.delete(turn.pending.inputId);
    this.turns.push(turnProjectionOf(start, "queued", this.now().toISOString()));
    await this.startTurn(start, turn.runtime);
  }

  private async startTurn(start: TurnStart, runtime: TurnRunContext): Promise<void> {
    await this.recorder.beginTurn(this.sessionId, start);
    this.removeFromQueue(start.turnId);
    this.queued.delete(start.turnId);
    const controller = new AbortController();
    this.active = { start, runtime, controller, cancelRequested: false };
    this.activeTurnId = start.turnId;
    this.updateTurn(start.turnId, {
      status: "running",
      startedAt: this.now().toISOString(),
    });
    this.sequence = await this.recorder.lastSeq(this.sessionId);
    for (const waiter of this.turnStartWaiters.get(start.turnId) ?? []) {
      waiter.resolve(start.messageId);
    }
    this.turnStartWaiters.delete(start.turnId);
    void this.executeTurn(this.active);
  }

  private async executeTurn(active: ActiveTurn): Promise<void> {
    let finish: TurnFinish;
    try {
      finish = await this.executor.run(active.start, active.runtime, active.controller.signal);
      if (finish.turnId !== active.start.turnId) {
        throw new Error(`TurnExecutor 返回了不同的 turnId：${finish.turnId}`);
      }
    } catch (error) {
      finish = {
        turnId: active.start.turnId,
        outcome: active.cancelRequested ? "aborted" : "failed",
        reason: active.cancelRequested ? "cancelled" : "unknown",
        ...(active.cancelRequested ? {} : { errorText: sessionErrorText(error) }),
      };
    }
    if (active.cancelRequested) {
      finish = { ...finish, outcome: "aborted", reason: "cancelled" };
    }

    await this.mutate(async () => {
      if (this.active !== active) return;
      await this.recorder.finishTurn(this.sessionId, finish.turnId, finish);
      // 模型已经收尾但没等到下一个 step 的 steer：降级为 queue，下一 Turn 继续处理。
      const demoted = await this.inbox.demoteTurn(this.sessionId, finish.turnId);
      for (const pending of demoted) {
        this.pendingRuntimes.set(pending.inputId, {
          runtime: active.runtime,
          source: "user",
          agentId: active.start.agentId,
        });
      }
      this.active = undefined;
      this.activeTurnId = undefined;
      this.updateTurn(finish.turnId, {
        status: finish.outcome,
        finishedAt: this.now().toISOString(),
        ...(finish.reason === undefined ? {} : { finishReason: finish.reason }),
        ...(finish.errorText === undefined ? {} : { errorText: finish.errorText }),
      });
      this.sequence = await this.recorder.lastSeq(this.sessionId);
      this.recordTurnFinished(
        finish.turnId,
        active.start.messageId,
        finish.outcome,
        finish.errorText,
      );
      await this.scheduleNext();
    });
  }

  private recordTurnFinished(
    turnId: TurnId,
    messageId: string | undefined,
    outcome: TurnOutcome,
    errorText?: string,
  ): void {
    this.finishedTurns.set(turnId, {
      ...(messageId === undefined ? {} : { messageId }),
      outcome,
      ...(errorText === undefined ? {} : { errorText }),
    });
    for (const waiter of this.turnStartWaiters.get(turnId) ?? []) {
      if (messageId === undefined) {
        waiter.reject(new Error(`Turn 已结束且没有 assistant 消息：${turnId}`));
      } else {
        waiter.resolve(messageId);
      }
    }
    this.turnStartWaiters.delete(turnId);
    for (const resolve of this.turnFinishWaiters.get(turnId) ?? []) resolve(outcome);
    this.turnFinishWaiters.delete(turnId);
  }

  private createCompactionJob(
    request: ManualCompactionRequest,
    resolve: (result: ManualCompactionResult) => void,
    reject: (error: unknown) => void,
  ): PendingCompaction {
    const operationId = request.operationId ?? this.createOperationId();
    const controller = new AbortController();
    return {
      request: {
        sessionId: this.sessionId,
        operationId,
        ...(request.instructions === undefined ? {} : { instructions: request.instructions }),
      },
      controller,
      signal:
        request.signal === undefined
          ? controller.signal
          : AbortSignal.any([controller.signal, request.signal]),
      resolve,
      reject,
    };
  }

  private async executeCompaction(job: PendingCompaction): Promise<void> {
    try {
      const compactor = this.compactor;
      if (compactor === undefined) throw new Error("未配置压缩执行器");
      job.resolve(await compactor.compact(job.request, job.signal));
    } catch (error) {
      job.reject(error);
    } finally {
      await this.mutate(async () => {
        if (this.maintenance === job) this.maintenance = undefined;
        await this.scheduleNext();
      });
    }
  }

  private async cancelQueuedTurns(only?: TurnId): Promise<void> {
    const targets = only === undefined ? [...this.queued.keys()] : [only];
    for (const target of targets) {
      const queued = this.queued.get(target);
      if (queued === undefined) continue;
      await this.recorder.cancelQueuedTurn(this.sessionId, queued.start);
      this.removeFromQueue(target);
      this.queued.delete(target);
      this.updateTurn(target, {
        status: "aborted",
        finishReason: "cancelled",
        finishedAt: this.now().toISOString(),
      });
      this.sequence = await this.recorder.lastSeq(this.sessionId);
      this.recordTurnFinished(target, queued.start.messageId, "aborted");
    }
  }

  private removeFromQueue(target: TurnId): void {
    const index = this.queue.indexOf(target);
    if (index >= 0) this.queue.splice(index, 1);
  }

  private updateTurn(target: TurnId, patch: Partial<TurnProjection>): void {
    this.turns = this.turns.map((turn) => (turn.turnId === target ? { ...turn, ...patch } : turn));
  }

  private positionOf(target: TurnId): number {
    if (this.active?.start.turnId === target) return STARTED_POSITION;
    const index = this.queue.indexOf(target);
    if (index < 0) throw new Error(`Turn 不在队列中：${target}`);
    return index + FIRST_QUEUED_POSITION;
  }

  private isBusy(): boolean {
    // 恢复投影仍是 running 但没有本进程执行器：视为忙碌，避免与陈旧 Turn 并发写。
    if (this.active !== undefined || this.maintenance !== undefined) return true;
    return this.activeTurnId !== undefined;
  }

  private isIdle(): boolean {
    return !this.isBusy() && this.queue.length === 0 && this.maintenanceQueue.length === 0;
  }

  private notifyIdle(): void {
    if (!this.isIdle()) return;
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }

  private async mutate<T>(action: () => Promise<T>): Promise<T> {
    const run = this.mutation.then(action, action);
    this.mutation = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

function turnProjectionOf(start: TurnStart, status: TurnStatus, createdAt: string): TurnProjection {
  return {
    sessionId: start.sessionId,
    turnId: start.turnId,
    source: start.source,
    status,
    agentId: start.agentId,
    ...(start.input === undefined ? {} : { input: start.input }),
    assistantMessageIds: [],
    handoffCount: 0,
    createdAt,
  };
}

function isTerminalTurnStatus(status: TurnStatus): status is Extract<TurnStatus, TurnOutcome> {
  return status === "completed" || status === "failed" || status === "aborted";
}
