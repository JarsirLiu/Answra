/**
 * Session 底座装配：按唯一顺序接线上下文管理、条目漏斗、Step/Turn 执行、Scheduler 与启动恢复。
 *
 * 只做对象构造与观察口接线，不持有领域 prompt、工具授权或 Turn 语义；三个领域
 * （Conversation / Interview / Coding）共用本文件，差异项全部由调用方注入。
 * 这是 core 内唯一跨 `session` / `agent` / `context` 的接线模块：依赖顺序本身就是
 * 契约，按序线性展开比继续拆工厂更容易核对，故不按行数再切分。
 */
import { randomUUID } from "node:crypto";
import type { ConversationMessage, ConversationSnapshot } from "@answra/shared";
import type { TurnOutcome } from "@answra/shared/schema";
import { ProviderStepRunner, type ProviderStepRunnerOptions } from "../agent/providerStepRunner";
import type { AgentRuntime } from "../agent/runtime";
import { clearPendingImages } from "../attachment/pendingImages";
import { ContextCompactor } from "../context/compaction/compactor";
import { ContextPreparation } from "../context/preparation";
import { PreparationStepContextManager } from "../context/stepContextManager";
import { type ContextTranscript, createContextTranscript } from "../transcript/contextTranscript";
import type { SessionItemStore } from "../transcript/itemStore";
import { MemorySessionItemStore } from "../transcript/memoryItemStore";
import { loadSnapshotWithBoundaries } from "../transcript/snapshot";
import type { ConversationStore } from "../transcript/store";
import type {
  SessionCompactor,
  SessionId,
  StepRunner,
  StepRunnerResult,
  StepStart,
} from "./contracts";
import { sessionId as asSessionId } from "./contracts";
import type { SessionInboxStore } from "./inboxStore";
import { SessionItemRecorder, type SessionItemRecorderOptions } from "./itemRecorder";
import { MemoryInboxStore } from "./memoryInboxStore";
import { SessionRecoveryCoordinator } from "./recoveryCoordinator";
import { SessionFrameBus } from "./sessionFrameBus";
import { SessionRuntime } from "./sessionRuntime";
import type { SessionTurnDefaults } from "./sessionTurns";
import { SessionStepExecutor } from "./stepExecutor";
import { SessionTurnExecutor } from "./turnExecutor";

export interface SessionAssemblyOptions {
  agentRuntime: AgentRuntime;
  store: ConversationStore;
  /** 领域准备模型请求的唯一入口：prompt、上下文与工具授权都在领域侧。 */
  prepare: ProviderStepRunnerOptions["prepare"];
  /** 是否清理旧工具结果；默认关闭（清理会改写模型可见上下文），关闭后只保留摘要压缩与确定性降级。 */
  pruneToolResults?: boolean;
  /** 多 Bot 交接的解析；单 Bot 领域不接线。 */
  resolveHandoff?: ProviderStepRunnerOptions["resolveHandoff"];
  /** handoff 落库前的 Bot 发现 ACL；单 Bot 领域不接线。 */
  authorizeHandoff?: SessionItemRecorderOptions["authorizeHandoff"];
  /** 条目投影与恢复时补齐的 Bot 身份 / Turn 来源，由领域显式提供。 */
  defaults: SessionTurnDefaults;
  /** 手动压缩入口；不接线时该领域的 SessionRuntime 不支持手动压缩。 */
  compactor?: SessionCompactor;
  /** durable 底座；缺省使用内存实现，宿主注入 SQLite 实现。 */
  sessionItems?: SessionItemStore;
  /** 上下文读取面；缺省按 `sessionItems` 构造。 */
  contextTranscript?: ContextTranscript;
  /** 未投递输入收件箱；与条目同生命周期。 */
  sessionInbox?: SessionInboxStore;
  /** durable/live 帧广播口；宿主传入同一实例即可跨领域共享。 */
  sessionFrames?: SessionFrameBus;
  /** 测试注入的 StepRunner；生产由 ProviderStepRunner 提供。 */
  stepRunner?: StepRunner;
  /** 权威快照推送；不接线时所有推送为 no-op。 */
  onSnapshot?: (snapshot: ConversationSnapshot) => void | Promise<void>;
  /** 已收口 assistant 消息观察口；朗读等领域能力从这里接。 */
  onAssistantMessageFinished?: (sessionId: SessionId, message: ConversationMessage) => void;
  /** 领域对 Turn 终态的观察；核心用量记录总是先执行，领域清理也在这里完成。 */
  onTurnFinished?: (sessionId: SessionId, outcome: TurnOutcome) => void | Promise<void>;
  /** 领域额外的 step 收口；核心用量记录总是先执行。 */
  onStepFinished?: (step: StepStart, result: StepRunnerResult) => void | Promise<void>;
  /** step 结束立即刷新用量快照；目前只有 coding 的共享状态行需要。 */
  refreshSnapshotAfterStep?: boolean;
}

export interface SessionAssembly {
  contextPreparation: ContextPreparation;
  sessionRuntime: SessionRuntime;
  recovery: SessionRecoveryCoordinator;
  /** 上下文读取面；领域投影与边界快照共用同一实例。 */
  contextTranscript: ContextTranscript;
  /** 读取权威快照（含条目派生的压缩边界）并交给宿主；没有宿主回调时是 no-op。 */
  pushSnapshot: (sessionId: SessionId) => Promise<void>;
}

export function assembleSession(options: SessionAssemblyOptions): SessionAssembly {
  const { agentRuntime, store, onSnapshot } = options;
  const items = options.sessionItems ?? new MemorySessionItemStore();
  const contextTranscript =
    options.contextTranscript ??
    createContextTranscript({
      items,
    });
  const loadSnapshot = (sessionId: SessionId): Promise<ConversationSnapshot> =>
    loadSnapshotWithBoundaries(store, contextTranscript, sessionId);
  const pushSnapshot = async (sessionId: SessionId): Promise<void> => {
    if (onSnapshot === undefined) return;
    await onSnapshot(await loadSnapshot(sessionId));
  };

  const inbox = options.sessionInbox ?? new MemoryInboxStore();
  const frames = options.sessionFrames ?? new SessionFrameBus();

  // 装配顺序是契约：recorder 必须先于 compactor 存在，压缩条目才能走同一条漏斗；
  // 而 recorder 的 Turn 终态回调需要 compactor 装配出的 ContextPreparation，因此晚绑定。
  let preparation: ContextPreparation | undefined;
  const requirePreparation = (): ContextPreparation => {
    if (preparation === undefined) {
      throw new Error("会话装配未完成：Turn 终态早于 ContextPreparation 创建");
    }
    return preparation;
  };

  const recorder = new SessionItemRecorder({
    items,
    store,
    frames,
    onSnapshot: (sessionId) => pushSnapshot(sessionId),
    onTurnFinished: async (sessionId, outcome) => {
      await requirePreparation().recordTurnFinished(sessionId, outcome);
      await options.onTurnFinished?.(sessionId, outcome);
    },
    ...(options.authorizeHandoff === undefined
      ? {}
      : { authorizeHandoff: options.authorizeHandoff }),
    ...(options.onAssistantMessageFinished === undefined
      ? {}
      : { onAssistantMessageFinished: options.onAssistantMessageFinished }),
  });

  const contextCompactor = new ContextCompactor({
    transcript: contextTranscript,
    // 压缩条目必须走条目漏斗：写条目、发布 durable 帧、推进快照 `lastSeq` 一次完成。
    appendCompactionItem: (conversationId, draft) =>
      recorder.appendCompactionItem(asSessionId(conversationId), draft),
    contextState: store,
    generate: ({ prompt, maxOutputTokens, accessToken, signal }) =>
      agentRuntime.generateText({
        prompt,
        maxOutputTokens,
        accessToken,
        ...(signal ? { signal } : {}),
      }),
    ...(onSnapshot === undefined
      ? {}
      : { onStatus: (conversationId) => pushSnapshot(asSessionId(conversationId)) }),
  });
  const contextPreparation = new ContextPreparation({
    compactor: contextCompactor,
    contextStateStore: store,
    modelCapacityTokens: () => agentRuntime.chatContextWindow(),
    pruneToolResults: options.pruneToolResults ?? false,
  });
  preparation = contextPreparation;

  const runner =
    options.stepRunner ??
    new ProviderStepRunner({
      getEndpoint: () => agentRuntime.chatEndpoint(),
      prepare: options.prepare,
      contextManager: new PreparationStepContextManager(contextPreparation),
      ...(options.resolveHandoff === undefined ? {} : { resolveHandoff: options.resolveHandoff }),
      onRequestFinished: async ({ sessionId, contextInputTokens }) => {
        await contextPreparation.recordRequestUsage(sessionId, contextInputTokens);
        await pushSnapshot(asSessionId(sessionId));
      },
      tokenProvider: agentRuntime.modelTokenProvider(),
    });

  const stepExecutor = new SessionStepExecutor({
    recorder,
    runner,
    onStepFinished: async (step, result) => {
      await contextPreparation.recordStepFinished(step.sessionId, {
        index: step.index,
        ...(result.requestTokens?.firstInputTokens === undefined
          ? {}
          : { anchorInputTokens: result.requestTokens.firstInputTokens }),
      });
      await options.onStepFinished?.(step, result);
      if (options.refreshSnapshotAfterStep) await pushSnapshot(step.sessionId);
    },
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
    ...(options.compactor === undefined ? {} : { compactor: options.compactor }),
    defaults: options.defaults,
    createMessageId: () => randomUUID(),
    onSessionReleased: (sessionId) => clearPendingImages(sessionId),
  });
  const recovery = new SessionRecoveryCoordinator({
    recoverFacts: (sessionId) => sessionRuntime.recoverFacts(sessionId),
    refreshTranscript: (sessionId) => sessionRuntime.refreshTranscript(sessionId),
    resumeQueued: (sessionId, runtime) => sessionRuntime.resumeQueued(sessionId, runtime),
    onRecovered: async (sessionId, plan) => {
      if (plan.closedTurnIds.length > 0) await pushSnapshot(sessionId);
    },
  });

  return { contextPreparation, sessionRuntime, recovery, contextTranscript, pushSnapshot };
}
