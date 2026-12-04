/**
 * Interview application：拥有演练/资料整理的文本回合与语音结算后的自动回复。
 * Turn/Step 状态由 `SessionRuntime` 持有，本文件只做领域装配、宿主端口与兼容 DTO 接线。
 */
import { randomUUID } from "node:crypto";
import type {
  ConversationImage,
  ConversationMessage,
  ConversationSnapshot,
  InterviewProfileSeed,
  InterviewSessionMode,
} from "@answra/shared";
import type { SessionFrame, TurnOutcome } from "@answra/shared/schema";
import type { AgentExecutor, AgentId } from "../core/agent/definition";
import { ProviderStepRunner } from "../core/agent/providerStepRunner";
import type { AgentRuntime } from "../core/agent/runtime";
import { ContextCompactor } from "../core/context/compaction/compactor";
import { ContextPreparation } from "../core/context/preparation";
import { PreparationStepContextManager } from "../core/context/stepContextManager";
import { validateModelRequest } from "../core/model/requestContent";
import type { SessionId, StepRunner } from "../core/session/contracts";
import { sessionId as asSessionId, turnId as asTurnId } from "../core/session/contracts";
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
import { createUserMessage } from "../core/transcript/message";
import type { ConversationStore } from "../core/transcript/store";
import type { CommittedInterviewTurn, InterviewAgentInput } from "./contracts";
import { InterviewReplyLoop } from "./reply/loop";
import { createInterviewStepBinding } from "./stepBinding";

export interface InterviewApplicationOptions {
  agentRuntime: AgentRuntime;
  store: ConversationStore;
  executor: AgentExecutor<InterviewAgentInput>;
  /** 面试演练回复的 assistant 消息归属。 */
  authorAgentId: AgentId;
  /** 该 Application 所属的持久化模式；创建会话时显式写入 `sessions.mode`。 */
  mode: InterviewSessionMode;
  requestAccessToken: () => Promise<string>;
  /** durable 会话条目；缺省使用内存实现，桌面宿主注入 SQLite 实现。 */
  sessionItems?: SessionItemStore;
  /** 未投递输入收件箱；缺省使用内存实现，宿主可与条目共用同一数据库。 */
  sessionInbox?: SessionInboxStore;
  /** durable/live 帧广播口；宿主传入同一实例即可跨领域共享。 */
  sessionFrames?: SessionFrameBus;
  /** 测试注入的 StepRunner；生产由 ProviderStepRunner 提供。 */
  stepRunner?: StepRunner;
  onSnapshot: (snapshot: ConversationSnapshot) => Promise<void>;
  onTurnCommitted: (turn: CommittedInterviewTurn) => void;
  /** 已收口的 assistant 消息；演练宿主据此发朗读意图，辅助/资料不接线。 */
  onAssistantReply?: (conversationId: string, message: ConversationMessage) => void;
  /** Turn 终态观察口；宿主用它取走本轮提交的交接请求。 */
  onTurnFinished?: (conversationId: string, outcome: TurnOutcome) => void;
  onError: (stage: "append" | "reply", error: unknown) => void;
}

export class InterviewApplication {
  private readonly agentRuntime: AgentRuntime;
  private readonly store: ConversationStore;
  private readonly authorAgentId: AgentId;
  private readonly mode: InterviewSessionMode;
  private readonly requestAccessToken: () => Promise<string>;
  private readonly onSnapshot: (snapshot: ConversationSnapshot) => Promise<void>;
  private readonly onError: InterviewApplicationOptions["onError"];
  private readonly contextCompactor: ContextCompactor;
  private readonly contextPreparation: ContextPreparation;
  private readonly sessionFrames: SessionFrameBus;
  private readonly sessionRuntime: SessionRuntime;
  private readonly recovery: SessionRecoveryCoordinator;
  private readonly replyLoop: InterviewReplyLoop;
  private workspaceRoot: string | null = null;
  private interviewDataRoot: string | null = null;
  private profileSeed: InterviewProfileSeed | null = null;
  /** 画像是否就绪（引导已完成）；演练/辅助打开时据此决定是否自动开场。 */
  private profileReady = true;
  /** 等待下一次 opening Turn 消费的交接说明；只按会话记录，不落库。 */
  private readonly pendingHandoffs = new Map<string, string>();
  /** 已消费交接说明的会话；opening Turn 结束后连同说明一起丢弃。 */
  private readonly handoffTurns = new Set<string>();

  constructor(options: InterviewApplicationOptions) {
    this.agentRuntime = options.agentRuntime;
    this.store = options.store;
    this.authorAgentId = options.authorAgentId;
    this.mode = options.mode;
    this.requestAccessToken = options.requestAccessToken;
    this.onSnapshot = options.onSnapshot;
    this.onError = options.onError;
    this.sessionFrames = options.sessionFrames ?? new SessionFrameBus();
    this.contextCompactor = new ContextCompactor({
      store: options.store,
      generate: ({ prompt, accessToken, signal }) =>
        options.agentRuntime.generateText({
          prompt,
          accessToken,
          ...(signal ? { signal } : {}),
        }),
      onSnapshot: options.onSnapshot,
    });
    this.contextPreparation = new ContextPreparation({
      compactor: this.contextCompactor,
      contextStateStore: options.store,
      contextWindow: () => options.agentRuntime.chatContextWindow(),
    });

    const items = options.sessionItems ?? new MemorySessionItemStore();
    const inbox = options.sessionInbox ?? new MemoryInboxStore();
    const onAssistantReply = options.onAssistantReply;
    const recorder = new SessionItemRecorder({
      items,
      store: options.store,
      frames: this.sessionFrames,
      onSnapshot: (id) => this.pushSnapshot(id),
      onTurnFinished: (id, outcome) => {
        this.contextPreparation.recordTurnFinished(id, outcome);
        // 只有消费过交接的 opening Turn 才清空；失败/中止同样丢弃，避免污染后续回合。
        if (this.handoffTurns.delete(id)) this.pendingHandoffs.delete(id);
        options.onTurnFinished?.(id, outcome);
      },
      ...(onAssistantReply === undefined
        ? {}
        : {
            onAssistantMessageFinished: (id: SessionId, message: ConversationMessage) =>
              onAssistantReply(id, message),
          }),
    });
    const binding = createInterviewStepBinding({
      executor: options.executor,
      workspaceRoot: () => this.workspaceRoot,
      interviewDataRoot: () => this.interviewDataRoot,
      profileSeed: () => this.profileSeed,
      handoffTask: (conversationId) => this.pendingHandoffs.get(conversationId) ?? null,
    });
    const runner =
      options.stepRunner ??
      new ProviderStepRunner({
        getEndpoint: () => this.agentRuntime.chatEndpoint(),
        prepare: binding.prepare,
        contextManager: new PreparationStepContextManager(this.contextPreparation),
        onRequestFinished: async ({ sessionId, contextInputTokens }) => {
          await this.contextPreparation.recordRequestUsage(sessionId, contextInputTokens);
          await this.pushSnapshot(sessionId);
        },
        tokenProvider:
          typeof this.agentRuntime.modelTokenProvider === "function"
            ? this.agentRuntime.modelTokenProvider()
            : undefined,
      });
    const stepExecutor = new SessionStepExecutor({
      recorder,
      runner,
      onStepFinished: (step, result) =>
        this.contextPreparation.recordStepFinished(step.sessionId, {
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
    this.sessionRuntime = new SessionRuntime({
      items,
      inbox,
      store: options.store,
      recorder,
      executor: turnExecutor,
      // 面试只有一位面试官 Bot；转写与开场都由它回复。
      defaults: { agentId: options.authorAgentId, source: "reply" },
      createMessageId: () => randomUUID(),
    });
    this.recovery = new SessionRecoveryCoordinator({
      recoverFacts: (id) => this.sessionRuntime.recoverFacts(id),
      refreshTranscript: (id) => this.sessionRuntime.refreshTranscript(id),
      resumeQueued: (id, runtime) => this.sessionRuntime.resumeQueued(id, runtime),
      onRecovered: async (id, plan) => {
        if (plan.closedTurnIds.length > 0) await this.pushSnapshot(id);
      },
    });

    this.replyLoop = new InterviewReplyLoop({
      ports: {
        appendUserTurn: (conversationId, turns, text) =>
          this.appendUserTurn(conversationId, turns, text, options.onTurnCommitted),
        startReply: async (conversationId) => {
          const { turnId } = await this.startReply(conversationId);
          return { turnId };
        },
        cancelReply: (conversationId, turnId) => this.cancel(conversationId, turnId),
        waitForReply: (conversationId, turnId) => this.waitForTurn(conversationId, turnId),
        onError: options.onError,
      },
    });
  }

  setWorkspaceRoot(root: string | null): void {
    this.workspaceRoot = root;
  }

  setInterviewDataRoot(root: string | null): void {
    this.interviewDataRoot = root;
  }

  setProfileSeed(seed: InterviewProfileSeed | null): void {
    this.profileSeed = seed;
  }

  setProfileReady(ready: boolean): void {
    this.profileReady = ready;
  }

  /**
   * 记录一次交接任务，交给该会话下一次 opening Turn 消费。
   * 传 `null` 取消尚未消费的任务；已开始的 Turn 不受影响。
   */
  setHandoffTask(conversationId: string, task: string | null): void {
    if (task === null) {
      this.pendingHandoffs.delete(conversationId);
      return;
    }
    this.pendingHandoffs.set(conversationId, task);
  }

  start(): void {
    this.replyLoop.start();
  }

  /**
   * 打开会话只恢复事实：辅助永不主动开场，演练只在宿主要求交接时开场，
   * 资料整理是引导阶段，保留一次主动开场。
   */
  async open(conversationId: string): Promise<{ snapshot: ConversationSnapshot; turnId?: string }> {
    const snapshot = await this.createConversation(conversationId);
    if (this.mode === "assist") return { snapshot };
    if (this.mode === "rehearsal" && !this.pendingHandoffs.has(conversationId)) return { snapshot };
    return this.maybeOpen(conversationId, snapshot);
  }

  /**
   * 显式开始一次会话：演练麦克风启动与「开始面试演练」走这里。
   * 只有演练与资料整理允许对空会话发起开场；辅助只确保会话存在。
   */
  async beginSession(
    conversationId: string,
  ): Promise<{ snapshot: ConversationSnapshot; turnId?: string }> {
    const snapshot = await this.createConversation(conversationId);
    if (this.mode === "assist") return { snapshot };
    return this.maybeOpen(conversationId, snapshot);
  }

  /**
   * 开场是唯一的模型自启动点：空会话、无活动 Turn、端点可用且画像就绪时才提交。
   * 交接是内部阶段切换，绕过画像门禁，并且只消费一次。
   */
  private async maybeOpen(
    conversationId: string,
    snapshot: ConversationSnapshot,
  ): Promise<{ snapshot: ConversationSnapshot; turnId?: string }> {
    const hasHandoff = this.pendingHandoffs.has(conversationId);
    // 打开不是模型调用：没有端点时只恢复空会话，等用户发送时再按统一门禁处理。
    if (snapshot.activeTurnId || !this.agentRuntime.hasChatEndpoint()) return { snapshot };
    if (snapshot.messages.length > 0 && !hasHandoff) return { snapshot };
    // 引导未完成时不自动请求；交接是内部阶段切换，即使画像未就绪也必须开场。
    if (!hasHandoff && !this.profileReady) return { snapshot };
    // 先标记这一轮 opening 消费交接，再提交：opening 可能在任何 await 之后立刻开始准备。
    if (hasHandoff) this.handoffTurns.add(conversationId);
    const started = await this.startReply(conversationId, "opening");
    // 开场也是「当前回复」：用户开口时 reply loop 必须先中断它，再把语音写成 user 消息。
    this.replyLoop.track(
      conversationId,
      started.turnId,
      this.waitForTurn(conversationId, started.turnId),
    );
    return { snapshot: started.snapshot, turnId: started.turnId };
  }

  turnSettled(
    conversationId: string,
    turns: readonly CommittedInterviewTurn[],
    text: string,
  ): Promise<void> {
    return this.replyLoop.turnSettled(conversationId, turns, text);
  }

  /** 演练文本输入：先落 user 消息，再用同一 Agent 开始回复。 */
  async sendText(
    conversationId: string,
    text: string,
  ): Promise<{ turnId: string; snapshot: ConversationSnapshot }> {
    const trimmed = text.trim();
    if (!trimmed || trimmed.length > 32_000) throw new Error("面试消息无效或过长");
    return this.sendMessage(conversationId, { text: trimmed, images: [] });
  }

  /** 资料 intake 输入：文本与粘贴图片作为同一条 user 消息落账，再开始回复。 */
  async sendMessage(
    conversationId: string,
    request: { text: string; images: readonly ConversationImage[] },
  ): Promise<{ turnId: string; snapshot: ConversationSnapshot }> {
    validateModelRequest(request);
    const text = request.text.trim();
    if (!text && request.images.length === 0) throw new Error("面试消息无效或过长");
    const session = await this.ensureRecovered(conversationId);
    const appended = await this.sessionRuntime.appendUserMessage(
      session,
      createUserMessage(randomUUID(), { text, images: [...request.images] }),
    );
    await this.onSnapshot(appended);
    return this.startReply(conversationId);
  }

  stop(): Promise<void> {
    return this.replyLoop.stop();
  }

  /** 退出屏障：先停回复循环，再等待所有演练 Turn 的终态落账。 */
  async shutdown(): Promise<void> {
    await this.replyLoop.stop();
    await this.sessionRuntime.shutdown();
  }

  /**
   * 纯读：只返回已有事实，不触发恢复、不创建 Scheduler。
   * 恢复只由 open / beginSession / send 与所属领域的显式入口触发。
   */
  async getSnapshot(conversationId: string): Promise<ConversationSnapshot> {
    if (!(await this.store.exists(conversationId)))
      return { conversationId, lastSeq: 0, messages: [] };
    return this.loadRecoverySnapshot(conversationId);
  }

  async createConversation(conversationId: string): Promise<ConversationSnapshot> {
    await this.store.create(conversationId, undefined, {
      scope: "interview",
      mode: this.mode,
      ...(this.workspaceRoot ? { workspaceRoot: this.workspaceRoot } : {}),
    });
    await this.sessionRuntime.createSession(asSessionId(conversationId));
    return this.loadRecoveredSnapshot(conversationId);
  }

  /**
   * 清空本领域的会话：先取消活动 Turn、丢掉恢复标记，再清条目与 Scheduler。
   * 清空不是删除：持久化层保留会话身份，因此这里不经过恢复链，也不重建会话。
   */
  async clearConversation(conversationId: string): Promise<ConversationSnapshot> {
    // 没有事实时补齐会话身份，保证清空后仍可继续发送，而不是让下一次发送撞上「会话不存在」。
    if (!(await this.store.exists(conversationId))) return this.createConversation(conversationId);
    const session = asSessionId(conversationId);
    await this.sessionRuntime.cancelSession(session);
    this.pendingHandoffs.delete(conversationId);
    this.handoffTurns.delete(conversationId);
    this.recovery.forget(session);
    await this.store.clear(conversationId);
    await this.sessionRuntime.clear(session);
    return this.loadRecoverySnapshot(conversationId);
  }

  cancel(conversationId: string, turnId: string): void {
    void this.sessionRuntime
      .cancel(asSessionId(conversationId), asTurnId(turnId))
      .catch((error: unknown) => {
        this.onError("reply", error);
      });
  }

  waitForTurn(conversationId: string, turnId: string): Promise<void> {
    return this.sessionRuntime
      .waitForTurn(asSessionId(conversationId), asTurnId(turnId))
      .then(() => undefined);
  }

  /** 按 durable `seq` 读取条目帧；面试演练的 UI 与文本会话共用。 */
  async readFrames(conversationId: string, afterSeq: number): Promise<SessionFrame[]> {
    return this.sessionRuntime.readFramesAfter(asSessionId(conversationId), afterSeq);
  }

  /** 立即中止活动 Turn；宿主硬退出时使用，正常退出走 `shutdown`。 */
  dispose(): void {
    this.sessionRuntime.dispose();
  }

  private async loadRecoveredSnapshot(conversationId: string): Promise<ConversationSnapshot> {
    await this.ensureRecovered(conversationId);
    return this.loadRecoverySnapshot(conversationId);
  }

  /**
   * 启动恢复只允许在 scheduler 创建前执行；顺序与并发去重由
   * `SessionRecoveryCoordinator` 统一持有，领域不复制恢复流程。
   */
  private async ensureRecovered(conversationId: string): Promise<SessionId> {
    const id = asSessionId(conversationId);
    await this.recovery.ensure(id, { getAccessToken: this.requestAccessToken });
    return id;
  }

  private async appendUserTurn(
    conversationId: string,
    turns: readonly CommittedInterviewTurn[],
    text: string,
    onTurnCommitted: (turn: CommittedInterviewTurn) => void,
  ): Promise<void> {
    const session = await this.ensureRecovered(conversationId);
    const snapshot = await this.sessionRuntime.appendUserMessage(
      session,
      createUserMessage(randomUUID(), { text, images: [] }),
    );
    await this.onSnapshot(snapshot);
    for (const turn of turns) onTurnCommitted(turn);
  }

  private async startReply(
    conversationId: string,
    source: "opening" | "reply" = "reply",
  ): Promise<{ turnId: string; snapshot: ConversationSnapshot }> {
    // 端点未配置时在入队前失败：已写入的 user 消息保留，不产生空的 assistant 占位。
    if (typeof this.agentRuntime.chatEndpoint === "function") this.agentRuntime.chatEndpoint();
    const session = await this.ensureRecovered(conversationId);
    const submission = await this.sessionRuntime.submit({
      sessionId: session,
      source,
      agentId: this.authorAgentId,
      runtime: { getAccessToken: this.requestAccessToken },
    });
    return {
      turnId: submission.turnId,
      snapshot: await this.loadRecoverySnapshot(conversationId),
    };
  }

  private async loadRecoverySnapshot(conversationId: string): Promise<ConversationSnapshot> {
    return this.store.load(conversationId);
  }

  private async pushSnapshot(conversationId: string): Promise<void> {
    await this.onSnapshot(await this.loadRecoverySnapshot(conversationId));
  }
}
