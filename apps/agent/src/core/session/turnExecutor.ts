/** 一轮问答的 Turn 内编排：当前 Bot、step 循环与同 Turn handoff；不写终态条目。 */
import { randomUUID } from "node:crypto";
import type { AgentFinishReason, AgentUsage } from "@answra/shared/schema";
import { assertHandoffTask } from "../team/handoff";
import type {
  StepExecutor,
  StepHandoff,
  StepId,
  StepResult,
  TurnExecutor,
  TurnFinish,
  TurnHandoff,
  TurnRecorder,
  TurnRunContext,
  TurnStart,
  TurnSteerPort,
} from "./contracts";
import { stepId } from "./contracts";
import { sessionErrorText } from "./sessionErrorText";

export interface SessionTurnExecutorOptions {
  recorder: TurnRecorder;
  stepExecutor: StepExecutor;
  /** assistant 消息 id 由 transcript 宿主提供；TurnExecutor 不拥有消息身份。 */
  createMessageId: () => string;
  createStepId?: () => StepId;
  now?: () => Date;
}

/** 本 Turn 已执行的 step 统计；`turn-end` 直接落库，不再有第二份 step 事实。 */
interface TurnStats {
  finishReason?: AgentFinishReason;
  usage?: AgentUsage;
}

export class SessionTurnExecutor implements TurnExecutor {
  private readonly recorder: TurnRecorder;
  private readonly stepExecutor: StepExecutor;
  private readonly createStepId: () => StepId;
  private readonly createMessageId: () => string;
  private readonly now: () => Date;

  constructor({
    recorder,
    stepExecutor,
    createMessageId,
    createStepId = () => stepId(randomUUID()),
    now = () => new Date(),
  }: SessionTurnExecutorOptions) {
    this.recorder = recorder;
    this.stepExecutor = stepExecutor;
    this.createStepId = createStepId;
    this.createMessageId = createMessageId;
    this.now = now;
  }

  async run(
    turn: TurnStart,
    runtime: TurnRunContext,
    signal: AbortSignal,
    steer?: TurnSteerPort,
  ): Promise<TurnFinish> {
    const startedAt = this.now().getTime();
    let agentId = turn.agentId;
    let messageId = turn.messageId;
    let handoff: StepHandoff | undefined;
    let index = 0;
    let toolStepIndex = 0;
    let executed = 0;
    const stats: TurnStats = {};

    const done = (
      outcome: TurnFinish["outcome"],
      reason: TurnFinish["reason"],
      errorText?: string,
    ): TurnFinish =>
      finish(
        turn,
        outcome,
        reason,
        stats,
        { steps: executed, durationMs: this.now().getTime() - startedAt },
        errorText,
      );

    /**
     * 收口前唯一闸门：Scheduler 在同一串行点确认收件箱没有待投递 steer 并把 Turn 封闭。
     * 返回 undefined 表示仍有 steer，必须继续 step，而不是把输入改写成新 Turn 或留给恢复。
     */
    const settle = async (candidate: TurnFinish): Promise<TurnFinish | undefined> => {
      if (steer === undefined) return candidate;
      return (await steer.trySeal(turn.turnId)) ? candidate : undefined;
    };

    while (true) {
      if (signal.aborted) return done("aborted", "cancelled");

      // 只有活动 Turn 的 steer 会在这里被取走；投递后写入 transcript，下一步请求自动可见。
      const steered = (await steer?.consumeSteers(turn.turnId)) ?? false;
      if (steered) {
        // 新输入投递重置该 Bot 的工具步额度：用户插入的指令必须能继续调用工具执行。
        toolStepIndex = 0;
      }
      if (steered && index > 0) {
        // 旧 assistant 消息已在 steer 之前产生内容；为后续 step 开新消息，
        // 避免整条 assistant 消息跨到用户插入之后，破坏模型上下文顺序。
        const nextMessageId = this.createMessageId();
        await this.recorder.beginSteeredAssistant(
          turn.sessionId,
          messageId,
          nextMessageId,
          agentId,
        );
        messageId = nextMessageId;
      }

      const result = await this.stepExecutor.run(
        {
          sessionId: turn.sessionId,
          turnId: turn.turnId,
          stepId: this.createStepId(),
          index,
          toolStepIndex,
          agentId,
          source: turn.source,
          messageId,
          ...(turn.input === undefined ? {} : { input: turn.input }),
          ...(handoff === undefined ? {} : { handoff }),
        },
        runtime,
        signal,
      );
      executed += 1;
      toolStepIndex += 1;
      if (result.usage !== undefined) stats.usage = result.usage;
      if (result.finishReason !== undefined) stats.finishReason = result.finishReason;

      if (result.outcome === "aborted" || signal.aborted) return done("aborted", "cancelled");

      // 一个 step 的终态先经 settle：若这一步期间到了 steer，Turn 继续而不是收口。
      const terminal =
        result.outcome === "failed"
          ? failedFinish(result, done)
          : result.finishReason === "error"
            ? done("failed", "model-error", result.errorText)
            : undefined;
      if (terminal !== undefined) {
        const settled = await settle(terminal);
        if (settled !== undefined) return settled;
        index += 1;
        continue;
      }

      if (result.continuation === "context-recovered") {
        index += 1;
        continue;
      }

      if (result.handoff !== undefined) {
        const fromAgentId = agentId;
        const nextHandoff = normalizeHandoff(result.handoff);
        const handoffError = validateHandoff(fromAgentId, nextHandoff);
        if (handoffError !== undefined) {
          const settled = await settle(done("failed", "handoff-failed", handoffError));
          if (settled !== undefined) return settled;
          index += 1;
          continue;
        }
        const sourceMessageId = messageId;
        const nextMessageId = this.createMessageId();
        await this.recorder.recordHandoff(turn.sessionId, {
          turnId: turn.turnId,
          fromAgentId,
          toAgentId: nextHandoff.toAgentId,
          task: nextHandoff.task,
          sourceMessageId,
          nextMessageId,
        });
        agentId = nextHandoff.toAgentId;
        messageId = nextMessageId;
        handoff = {
          fromAgentId,
          task: nextHandoff.task,
          sourceMessageId,
        };
        index += 1;
        continue;
      }

      if (result.finishReason === "tool-calls") {
        index += 1;
        continue;
      }

      const settled = await settle(done("completed", "completed"));
      if (settled !== undefined) return settled;
      index += 1;
    }
  }
}

function normalizeHandoff(handoff: TurnHandoff): TurnHandoff {
  return {
    toAgentId: handoff.toAgentId.trim(),
    task: handoff.task.trim(),
  };
}

function validateHandoff(fromAgentId: string, handoff: TurnHandoff): string | undefined {
  if (!handoff.toAgentId) return "交接目标不能为空";
  if (handoff.toAgentId === fromAgentId) return "交接目标不能是当前 Bot";
  try {
    assertHandoffTask(handoff.task);
    return undefined;
  } catch (error) {
    return sessionErrorText(error);
  }
}

function failedFinish(
  result: StepResult,
  done: (
    outcome: TurnFinish["outcome"],
    reason: TurnFinish["reason"],
    errorText?: string,
  ) => TurnFinish,
): TurnFinish {
  return done(
    "failed",
    result.failureReason ?? (result.finishReason === "error" ? "model-error" : "unknown"),
    result.errorText,
  );
}

function finish(
  turn: TurnStart,
  outcome: TurnFinish["outcome"],
  reason: TurnFinish["reason"],
  stats: TurnStats,
  counters: { steps: number; durationMs: number },
  errorText?: string,
): TurnFinish {
  return {
    turnId: turn.turnId,
    outcome,
    ...(reason === undefined ? {} : { reason }),
    ...(errorText === undefined ? {} : { errorText }),
    steps: counters.steps,
    durationMs: counters.durationMs,
    ...(stats.finishReason === undefined ? {} : { finishReason: stats.finishReason }),
    ...(stats.usage === undefined ? {} : { usage: stats.usage }),
  };
}
