import { describe, expect, it } from "vitest";
import type {
  StepExecutor,
  StepHandoff,
  StepResult,
  StepStart,
  StoredHandoff,
  TurnRecorder,
  TurnStart,
  TurnSteerPort,
} from "../../../src/core/session/contracts";
import { MemoryInboxStore } from "../../../src/core/session/memoryInboxStore";
import { SessionTurnExecutor } from "../../../src/core/session/turnExecutor";
import { TurnInbox } from "../../../src/core/session/turnInbox";
import { MemorySessionItemStore } from "../../../src/core/transcript/memoryItemStore";
import { TEST_SESSION_ID, TEST_TURN_ID, TEST_TURN_RUNTIME, userMessage } from "./fixtures";

class ScriptedStepExecutor implements StepExecutor {
  readonly calls: StepStart[] = [];
  private readonly results: StepResult[];

  constructor(...results: StepResult[]) {
    this.results = results;
  }

  async run(step: StepStart): Promise<StepResult> {
    this.calls.push(step);
    const result = this.results.shift();
    if (result === undefined) throw new Error("测试没有配置下一个 step 结果");
    return result;
  }
}

class RecordingTurnRecorder implements TurnRecorder {
  readonly handoffs: StoredHandoff[] = [];
  readonly steers: Array<{ turnId: string; messageId: string }> = [];
  readonly rotations: Array<{
    previousMessageId: string;
    nextMessageId: string;
    authorAgentId: string;
  }> = [];

  async recordUserMessage(): Promise<void> {}
  async recordSteer(_sessionId: string, message: { id: string }, turnId: string): Promise<void> {
    this.steers.push({ turnId, messageId: message.id });
  }
  async beginSteeredAssistant(
    _sessionId: string,
    previousMessageId: string,
    nextMessageId: string,
    authorAgentId: string,
  ): Promise<void> {
    this.rotations.push({ previousMessageId, nextMessageId, authorAgentId });
  }
  async beginTurn(): Promise<void> {}
  async finishTurn(): Promise<void> {}
  async cancelQueuedTurn(): Promise<void> {}
  async lastSeq(): Promise<number> {
    return 0;
  }

  async recordHandoff(_sessionId: string, handoff: StoredHandoff): Promise<void> {
    this.handoffs.push(handoff);
  }
}

function turnStart(overrides: Partial<TurnStart> = {}): TurnStart {
  return {
    sessionId: TEST_SESSION_ID,
    turnId: TEST_TURN_ID,
    source: "user",
    agentId: "general",
    messageId: "assistant-1",
    input: userMessage(),
    ...overrides,
  };
}

describe("SessionTurnExecutor", () => {
  it("loops through tool-call steps and reports the turn summary", async () => {
    const stepExecutor = new ScriptedStepExecutor(
      {
        stepId: "step-1" as StepResult["stepId"],
        outcome: "completed",
        finishReason: "tool-calls",
        usage: { inputTokens: 100, outputTokens: 20 },
      },
      {
        stepId: "step-2" as StepResult["stepId"],
        outcome: "completed",
        finishReason: "stop",
        usage: { inputTokens: 150, outputTokens: 30 },
      },
    );
    const executor = new SessionTurnExecutor({
      recorder: new RecordingTurnRecorder(),
      stepExecutor,
      createMessageId: () => "unused",
      now: () => new Date("2026-11-23T10:00:01.000Z"),
    });

    const finish = await executor.run(turnStart(), TEST_TURN_RUNTIME, new AbortController().signal);

    expect(stepExecutor.calls.map((step) => step.index)).toEqual([0, 1]);
    expect(finish).toEqual({
      turnId: TEST_TURN_ID,
      outcome: "completed",
      reason: "completed",
      steps: 2,
      durationMs: expect.any(Number),
      finishReason: "stop",
      usage: { inputTokens: 150, outputTokens: 30 },
    });
  });

  it("continues a recovered context overflow in a new project step", async () => {
    const stepExecutor = new ScriptedStepExecutor(
      {
        stepId: "step-1" as StepResult["stepId"],
        outcome: "completed",
        continuation: "context-recovered",
      },
      {
        stepId: "step-2" as StepResult["stepId"],
        outcome: "completed",
        finishReason: "stop",
      },
    );
    const executor = new SessionTurnExecutor({
      recorder: new RecordingTurnRecorder(),
      stepExecutor,
      createMessageId: () => "unused",
    });

    const finish = await executor.run(turnStart(), TEST_TURN_RUNTIME, new AbortController().signal);

    expect(stepExecutor.calls.map((step) => step.index)).toEqual([0, 1]);
    expect(finish).toMatchObject({ outcome: "completed", steps: 2, finishReason: "stop" });
  });

  it("records the handoff and continues the same turn as the target bot", async () => {
    const recorder = new RecordingTurnRecorder();
    const stepExecutor = new ScriptedStepExecutor(
      {
        stepId: "step-1" as StepResult["stepId"],
        outcome: "completed",
        finishReason: "stop",
        handoff: { toAgentId: "reviewer", task: "请复核实现" },
      },
      {
        stepId: "step-2" as StepResult["stepId"],
        outcome: "completed",
        finishReason: "stop",
      },
    );
    const executor = new SessionTurnExecutor({
      recorder,
      stepExecutor,
      createMessageId: () => "assistant-2",
    });

    const finish = await executor.run(turnStart(), TEST_TURN_RUNTIME, new AbortController().signal);

    expect(recorder.handoffs).toEqual([
      {
        turnId: TEST_TURN_ID,
        fromAgentId: "general",
        toAgentId: "reviewer",
        task: "请复核实现",
        sourceMessageId: "assistant-1",
        nextMessageId: "assistant-2",
      },
    ]);
    const second = stepExecutor.calls[1];
    expect(second).toMatchObject({ agentId: "reviewer", messageId: "assistant-2" });
    expect(second?.handoff).toEqual({
      fromAgentId: "general",
      task: "请复核实现",
      sourceMessageId: "assistant-1",
    } satisfies StepHandoff);
    expect(finish.outcome).toBe("completed");
    expect(finish.steps).toBe(2);
  });

  it("fails the turn when the handoff target is invalid", async () => {
    const recorder = new RecordingTurnRecorder();
    const stepExecutor = new ScriptedStepExecutor({
      stepId: "step-1" as StepResult["stepId"],
      outcome: "completed",
      finishReason: "stop",
      handoff: { toAgentId: "general", task: "交给自己" },
    });
    const executor = new SessionTurnExecutor({
      recorder,
      stepExecutor,
      createMessageId: () => "m",
    });

    const finish = await executor.run(turnStart(), TEST_TURN_RUNTIME, new AbortController().signal);

    expect(finish).toMatchObject({ outcome: "failed", reason: "handoff-failed" });
    expect(finish.errorText).toBe("交接目标不能是当前 Bot");
    expect(recorder.handoffs).toEqual([]);
    expect(stepExecutor.calls).toHaveLength(1);
  });

  it("fails the turn when the handoff task is empty", async () => {
    const recorder = new RecordingTurnRecorder();
    const stepExecutor = new ScriptedStepExecutor({
      stepId: "step-1" as StepResult["stepId"],
      outcome: "completed",
      finishReason: "stop",
      handoff: { toAgentId: "reviewer", task: "   " },
    });
    const executor = new SessionTurnExecutor({
      recorder,
      stepExecutor,
      createMessageId: () => "m",
    });

    const finish = await executor.run(turnStart(), TEST_TURN_RUNTIME, new AbortController().signal);

    expect(finish).toMatchObject({
      outcome: "failed",
      reason: "handoff-failed",
      errorText: "交接内容无效或过长",
    });
    expect(recorder.handoffs).toEqual([]);
  });

  it("advances the Turn step index across continued tool steps", async () => {
    const stepExecutor = new ScriptedStepExecutor(
      {
        stepId: "step-1" as StepResult["stepId"],
        outcome: "completed",
        finishReason: "tool-calls",
      },
      {
        stepId: "step-2" as StepResult["stepId"],
        outcome: "completed",
        finishReason: "stop",
      },
    );
    const executor = new SessionTurnExecutor({
      recorder: new RecordingTurnRecorder(),
      stepExecutor,
      createMessageId: () => "m",
    });

    await executor.run(turnStart(), TEST_TURN_RUNTIME, new AbortController().signal);

    expect(stepExecutor.calls.map((step) => step.index)).toEqual([0, 1]);
  });

  it("keeps the Turn step index increasing after a steer is delivered", async () => {
    const inbox = new MemoryInboxStore();
    await inbox.create(TEST_SESSION_ID);
    const recorder = new RecordingTurnRecorder();
    const calls: StepStart[] = [];
    const stepExecutor: StepExecutor = {
      async run(step) {
        calls.push(step);
        if (calls.length === 1) {
          await admitSteer(inbox, "steer-1", "重置工具步额度");
          return {
            stepId: "step-1" as StepResult["stepId"],
            outcome: "completed",
            finishReason: "tool-calls",
          };
        }
        return calls.length === 2
          ? {
              stepId: "step-2" as StepResult["stepId"],
              outcome: "completed",
              finishReason: "tool-calls",
            }
          : {
              stepId: "step-3" as StepResult["stepId"],
              outcome: "completed",
              finishReason: "stop",
            };
      },
    };
    const executor = new SessionTurnExecutor({
      recorder,
      stepExecutor,
      createMessageId: () => "m",
    });

    const finish = await executor.run(
      turnStart(),
      TEST_TURN_RUNTIME,
      new AbortController().signal,
      createSteerPort(inbox, recorder),
    );

    expect(finish.outcome).toBe("completed");
    // 第二步前投递了 steer：Turn 级 index 继续递增，不会因为新输入重新计数。
    expect(calls.map((step) => step.index)).toEqual([0, 1, 2]);
  });

  it("reports a failed step as a failed turn", async () => {
    const stepExecutor = new ScriptedStepExecutor({
      stepId: "step-1" as StepResult["stepId"],
      outcome: "failed",
      errorText: "工具执行失败",
    });
    const executor = new SessionTurnExecutor({
      recorder: new RecordingTurnRecorder(),
      stepExecutor,
      createMessageId: () => "m",
    });

    const finish = await executor.run(turnStart(), TEST_TURN_RUNTIME, new AbortController().signal);

    expect(finish).toMatchObject({
      outcome: "failed",
      reason: "unknown",
      errorText: "工具执行失败",
    });
  });

  it("maps a context-exhausted step failure to the terminal reason", async () => {
    const stepExecutor = new ScriptedStepExecutor({
      stepId: "step-1" as StepResult["stepId"],
      outcome: "failed",
      failureReason: "context-exhausted",
      errorText: "上下文超限，自动压缩未能缩小请求。",
    });
    const executor = new SessionTurnExecutor({
      recorder: new RecordingTurnRecorder(),
      stepExecutor,
      createMessageId: () => "m",
    });

    const finish = await executor.run(turnStart(), TEST_TURN_RUNTIME, new AbortController().signal);

    expect(finish).toMatchObject({
      outcome: "failed",
      reason: "context-exhausted",
      errorText: "上下文超限，自动压缩未能缩小请求。",
    });
  });

  it("maps an output-truncated step failure to the terminal reason", async () => {
    const stepExecutor = new ScriptedStepExecutor({
      stepId: "step-1" as StepResult["stepId"],
      outcome: "failed",
      finishReason: "length",
      failureReason: "output-truncated",
      errorText: "模型输出达到输出上限被截断，本轮未完成；请把任务拆成更小步骤后重试。",
    });
    const executor = new SessionTurnExecutor({
      recorder: new RecordingTurnRecorder(),
      stepExecutor,
      createMessageId: () => "m",
    });

    const finish = await executor.run(turnStart(), TEST_TURN_RUNTIME, new AbortController().signal);

    expect(finish).toMatchObject({
      outcome: "failed",
      reason: "output-truncated",
      errorText: "模型输出达到输出上限被截断，本轮未完成；请把任务拆成更小步骤后重试。",
    });
  });

  it("maps a provider error finish reason to model-error", async () => {
    const stepExecutor = new ScriptedStepExecutor({
      stepId: "step-1" as StepResult["stepId"],
      outcome: "completed",
      finishReason: "error",
      errorText: "模型返回错误",
    });
    const executor = new SessionTurnExecutor({
      recorder: new RecordingTurnRecorder(),
      stepExecutor,
      createMessageId: () => "m",
    });

    const finish = await executor.run(turnStart(), TEST_TURN_RUNTIME, new AbortController().signal);

    expect(finish).toMatchObject({
      outcome: "failed",
      reason: "model-error",
      errorText: "模型返回错误",
    });
  });

  it("returns aborted without running a step when the turn was already cancelled", async () => {
    const stepExecutor = new ScriptedStepExecutor();
    const executor = new SessionTurnExecutor({
      recorder: new RecordingTurnRecorder(),
      stepExecutor,
      createMessageId: () => "m",
    });
    const controller = new AbortController();
    controller.abort();

    const finish = await executor.run(turnStart(), TEST_TURN_RUNTIME, controller.signal);

    expect(finish).toMatchObject({ outcome: "aborted", reason: "cancelled", steps: 0 });
    expect(stepExecutor.calls).toEqual([]);
  });

  it("delivers pending steers before the first step and removes them from the inbox", async () => {
    const inbox = new MemoryInboxStore();
    await inbox.create(TEST_SESSION_ID);
    await admitSteer(inbox, "steer-1", "第一句插入");
    const recorder = new RecordingTurnRecorder();
    const stepExecutor = new ScriptedStepExecutor({
      stepId: "step-1" as StepResult["stepId"],
      outcome: "completed",
      finishReason: "stop",
    });
    const executor = new SessionTurnExecutor({
      recorder,
      stepExecutor,
      createMessageId: () => "m",
    });

    await executor.run(
      turnStart(),
      TEST_TURN_RUNTIME,
      new AbortController().signal,
      createSteerPort(inbox, recorder),
    );

    expect(recorder.steers).toEqual([{ turnId: TEST_TURN_ID, messageId: "steer-1" }]);
    await expect(inbox.list(TEST_SESSION_ID)).resolves.toEqual([]);
    expect(stepExecutor.calls).toHaveLength(1);
    expect(recorder.rotations).toEqual([]);
  });

  it("delivers a steer that arrived during a step before the next step", async () => {
    const inbox = new MemoryInboxStore();
    await inbox.create(TEST_SESSION_ID);
    const recorder = new RecordingTurnRecorder();
    const calls: StepStart[] = [];
    const stepExecutor: StepExecutor = {
      async run(step) {
        calls.push(step);
        if (calls.length === 1) {
          await admitSteer(inbox, "steer-1", "生成过程中插入");
          return {
            stepId: "step-1" as StepResult["stepId"],
            outcome: "completed",
            finishReason: "tool-calls",
          };
        }
        return {
          stepId: "step-2" as StepResult["stepId"],
          outcome: "completed",
          finishReason: "stop",
        };
      },
    };
    const executor = new SessionTurnExecutor({
      recorder,
      stepExecutor,
      createMessageId: () => "m",
    });

    const finish = await executor.run(
      turnStart(),
      TEST_TURN_RUNTIME,
      new AbortController().signal,
      createSteerPort(inbox, recorder),
    );

    expect(finish.outcome).toBe("completed");
    expect(recorder.steers).toEqual([{ turnId: TEST_TURN_ID, messageId: "steer-1" }]);
    expect(recorder.rotations).toEqual([
      { previousMessageId: "assistant-1", nextMessageId: "m", authorAgentId: "general" },
    ]);
    expect(calls.map((call) => call.messageId)).toEqual(["assistant-1", "m"]);
    expect(calls).toHaveLength(2);
    await expect(inbox.list(TEST_SESSION_ID)).resolves.toEqual([]);
  });

  it("keeps a steer pending when writing it to the transcript fails", async () => {
    const inbox = new MemoryInboxStore();
    await inbox.create(TEST_SESSION_ID);
    await admitSteer(inbox, "steer-1", "写条目失败时保留");
    class FailingRecorder extends RecordingTurnRecorder {
      override async recordSteer(): Promise<void> {
        throw new Error("写入 transcript 失败");
      }
    }
    const stepExecutor = new ScriptedStepExecutor();
    const recorder = new FailingRecorder();
    const executor = new SessionTurnExecutor({
      recorder,
      stepExecutor,
      createMessageId: () => "m",
    });

    await expect(
      executor.run(
        turnStart(),
        TEST_TURN_RUNTIME,
        new AbortController().signal,
        createSteerPort(inbox, recorder),
      ),
    ).rejects.toThrow("写入 transcript 失败");

    expect(stepExecutor.calls).toEqual([]);
    await expect(inbox.list(TEST_SESSION_ID)).resolves.toMatchObject([
      { inputId: "steer-1", delivery: "steer", turnId: TEST_TURN_ID },
    ]);
  });

  it("continues the turn when a steer arrives during the final step", async () => {
    const inbox = new MemoryInboxStore();
    await inbox.create(TEST_SESSION_ID);
    const recorder = new RecordingTurnRecorder();
    const calls: StepStart[] = [];
    const stepExecutor: StepExecutor = {
      async run(step) {
        calls.push(step);
        if (calls.length === 1) {
          await admitSteer(inbox, "steer-1", "回答完才发现");
          return {
            stepId: "step-1" as StepResult["stepId"],
            outcome: "completed",
            finishReason: "stop",
          };
        }
        return {
          stepId: "step-2" as StepResult["stepId"],
          outcome: "completed",
          finishReason: "stop",
        };
      },
    };
    const executor = new SessionTurnExecutor({
      recorder,
      stepExecutor,
      createMessageId: () => "m",
    });

    const finish = await executor.run(
      turnStart(),
      TEST_TURN_RUNTIME,
      new AbortController().signal,
      createSteerPort(inbox, recorder),
    );

    // 模型已经给了收尾信号，但那一 step 期间到达的 steer 必须在同一 Turn 内消费。
    expect(finish).toMatchObject({ outcome: "completed", steps: 2 });
    expect(recorder.steers).toEqual([{ turnId: TEST_TURN_ID, messageId: "steer-1" }]);
    expect(recorder.rotations).toHaveLength(1);
    expect(calls.map((call) => call.messageId)).toEqual(["assistant-1", "m"]);
    await expect(inbox.list(TEST_SESSION_ID)).resolves.toEqual([]);
  });
});

/** 用真实 TurnInbox 包装内存收件箱；Scheduler 之外的测试没有并发接纳，无需封闭状态。 */
function createSteerPort(inbox: MemoryInboxStore, recorder: TurnRecorder): TurnSteerPort {
  const turnInbox = new TurnInbox({
    sessionId: TEST_SESSION_ID,
    items: new MemorySessionItemStore(),
    store: inbox,
    recorder,
  });
  return {
    consumeSteers: (target) => turnInbox.consumeSteers(target),
    trySeal: async (target) => !(await turnInbox.hasSteers(target)),
  };
}

async function admitSteer(inbox: MemoryInboxStore, inputId: string, text: string): Promise<void> {
  await inbox.admit({
    inputId,
    sessionId: TEST_SESSION_ID,
    delivery: "steer",
    turnId: TEST_TURN_ID,
    text,
    images: [],
    createdAt: "2026-12-03T10:00:00.000Z",
  });
}
