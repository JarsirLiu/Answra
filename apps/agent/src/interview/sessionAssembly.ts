/**
 * Interview Session 装配：把会话底座（条目、收件箱、Scheduler、恢复、上下文压缩）
 * 一次性接线成 application 依赖的端口。
 *
 * 只做对象构造与回调接线，不判断回合语义、不读领域 prompt；应用层只持有装配结果。
 */
import { randomUUID } from "node:crypto";
import type {
  ConversationMessage,
  ConversationSnapshot,
  InterviewProfileSeed,
} from "@answra/shared";
import type { TurnOutcome } from "@answra/shared/schema";
import type { AgentExecutor, AgentId } from "../core/agent/definition";
import { ProviderStepRunner } from "../core/agent/providerStepRunner";
import type { AgentRuntime } from "../core/agent/runtime";
import { ContextCompactor } from "../core/context/compaction/compactor";
import { ContextPreparation } from "../core/context/preparation";
import { PreparationStepContextManager } from "../core/context/stepContextManager";
import type { StepRunner } from "../core/session/contracts";
import type { SessionInboxStore } from "../core/session/inboxStore";
import { SessionItemRecorder } from "../core/session/itemRecorder";
import { MemoryInboxStore } from "../core/session/memoryInboxStore";
import { SessionRecoveryCoordinator } from "../core/session/recoveryCoordinator";
import { SessionFrameBus } from "../core/session/sessionFrameBus";
import { SessionRuntime } from "../core/session/sessionRuntime";
import { SessionStepExecutor } from "../core/session/stepExecutor";
import { SessionTurnExecutor } from "../core/session/turnExecutor";
import type { SessionItemStore } from "../core/transcript/itemStore";
import { MemorySessionItemStore } from "../core/transcript/memoryItemStore";
import type { ConversationStore } from "../core/transcript/store";
import type { InterviewAgentInput } from "./contracts";
import { createInterviewStepBinding } from "./stepBinding";

export interface InterviewSessionAssemblyOptions {
  agentRuntime: AgentRuntime;
  store: ConversationStore;
  executor: AgentExecutor<InterviewAgentInput>;
  authorAgentId: AgentId;
  sessionItems?: SessionItemStore;
  sessionInbox?: SessionInboxStore;
  sessionFrames?: SessionFrameBus;
  /** 测试注入的 StepRunner；生产由 ProviderStepRunner 提供。 */
  stepRunner?: StepRunner;
  workspaceRoot: () => string | null;
  interviewDataRoot: () => string | null;
  profileSeed: () => InterviewProfileSeed | null;
  handoffTask: (conversationId: string) => string | null;
  onSnapshot: (snapshot: ConversationSnapshot) => Promise<void>;
  /** 已收口的 assistant 消息；演练宿主据此发朗读意图。 */
  onAssistantReply?: (conversationId: string, message: ConversationMessage) => void;
  /** Turn 终态观察口；宿主用它取走本轮提交的交接请求。 */
  onTurnFinished?: (conversationId: string, outcome: TurnOutcome) => void;
  /** 交接 Turn 收口后的领域清理；由 application 决定丢弃哪份交接说明。 */
  onTurnClosed?: (conversationId: string) => void;
}

export interface InterviewSessionAssembly {
  sessionRuntime: SessionRuntime;
  recovery: SessionRecoveryCoordinator;
  contextPreparation: ContextPreparation;
}

export function assembleInterviewSession(
  options: InterviewSessionAssemblyOptions,
): InterviewSessionAssembly {
  const { store, agentRuntime } = options;
  const sessionFrames = options.sessionFrames ?? new SessionFrameBus();
  const contextCompactor = new ContextCompactor({
    store,
    generate: ({ prompt, accessToken, signal }) =>
      agentRuntime.generateText({
        prompt,
        accessToken,
        ...(signal ? { signal } : {}),
      }),
    onSnapshot: options.onSnapshot,
  });
  const contextPreparation = new ContextPreparation({
    compactor: contextCompactor,
    contextStateStore: store,
    contextWindow: () => agentRuntime.chatContextWindow(),
  });

  const items = options.sessionItems ?? new MemorySessionItemStore();
  const inbox = options.sessionInbox ?? new MemoryInboxStore();
  const onAssistantReply = options.onAssistantReply;
  const recorder = new SessionItemRecorder({
    items,
    store,
    frames: sessionFrames,
    onSnapshot: async (id) => options.onSnapshot(await store.load(id)),
    onTurnFinished: (id, outcome) => {
      contextPreparation.recordTurnFinished(id, outcome);
      options.onTurnClosed?.(id);
      options.onTurnFinished?.(id, outcome);
    },
    ...(onAssistantReply === undefined
      ? {}
      : {
          onAssistantMessageFinished: (id, message) => onAssistantReply(id, message),
        }),
  });
  const binding = createInterviewStepBinding({
    executor: options.executor,
    workspaceRoot: options.workspaceRoot,
    interviewDataRoot: options.interviewDataRoot,
    profileSeed: options.profileSeed,
    handoffTask: options.handoffTask,
  });
  const runner =
    options.stepRunner ??
    new ProviderStepRunner({
      getEndpoint: () => agentRuntime.chatEndpoint(),
      prepare: binding.prepare,
      contextManager: new PreparationStepContextManager(contextPreparation),
      onRequestFinished: async ({ sessionId, contextInputTokens }) => {
        await contextPreparation.recordRequestUsage(sessionId, contextInputTokens);
        await options.onSnapshot(await store.load(sessionId));
      },
      tokenProvider:
        typeof agentRuntime.modelTokenProvider === "function"
          ? agentRuntime.modelTokenProvider()
          : undefined,
    });
  const stepExecutor = new SessionStepExecutor({
    recorder,
    runner,
    onStepFinished: (step, result) =>
      contextPreparation.recordStepFinished(step.sessionId, {
        index: step.index,
        ...(result.requestTokens?.firstInputTokens === undefined
          ? {}
          : { anchorInputTokens: result.requestTokens.firstInputTokens }),
      }),
  });
  const turnExecutor = new SessionTurnExecutor({
    recorder,
    stepExecutor,
    createMessageId: () => randomUUID(),
  });
  const sessionRuntime = new SessionRuntime({
    items,
    inbox,
    store,
    recorder,
    executor: turnExecutor,
    // 面试只有一位面试官 Bot；转写与开场都由它回复。
    defaults: { agentId: options.authorAgentId, source: "reply" },
    createMessageId: () => randomUUID(),
  });
  const recovery = new SessionRecoveryCoordinator({
    recoverFacts: (id) => sessionRuntime.recoverFacts(id),
    refreshTranscript: (id) => sessionRuntime.refreshTranscript(id),
    resumeQueued: (id, runtime) => sessionRuntime.resumeQueued(id, runtime),
    onRecovered: async (id, plan) => {
      if (plan.closedTurnIds.length > 0) await options.onSnapshot(await store.load(id));
    },
  });

  return { sessionRuntime, recovery, contextPreparation };
}
