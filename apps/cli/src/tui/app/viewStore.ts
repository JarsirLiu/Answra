/** TUI 投影 state：snapshot 初始化、事实帧折叠与 live 增量刷新；不碰终端 I/O。 */
import type { ConversationSnapshot, LiveFrame, SessionFrame } from "@answra/shared";
import type { TurnOutcome } from "@answra/shared/schema";
import {
  applyConversationSnapshot,
  type ConversationView,
  EMPTY_CONVERSATION_VIEW,
  foldConversationFrame,
  overlayLiveFrame,
} from "@answra/ui/conversation-view";
import type { TuiSetupStep } from "../modelSetup";
import {
  addNotification,
  EMPTY_NOTIFICATION_STATE,
  notificationTimeoutMs,
  promoteNext,
  removeNotification,
  type TuiNotification,
  type TuiNotificationState,
} from "../notices/notification";
import type { TuiPanel } from "../panels/panel";
import type { TuiCompactionBoundary } from "../transcript/compactionBoundary";
import {
  presenceFrameOf,
  presenceTitle,
  samePresence,
  sessionTitleOfMessages,
  type TuiSessionPresence,
  type TuiSessionRunStatus,
  type TuiSessionRuntimeFact,
} from "./sessionPresence";

const TUI_LIVE_BATCH_MS = 16;
/** live 增量积压上限：超过就先刷新，避免长时间不渲染。 */
const TUI_LIVE_QUEUE_MAX = 2_048;

/** 缺口重读口：durable 帧不连续时整段重读，不在本地推演缺失状态。 */
export interface TuiFrameReader {
  readFrames(conversationId: string, afterSeq: number): Promise<SessionFrame[]>;
}

export type TuiRunPhase = TuiSessionRunStatus;

/** host 排队 turn 的展示投影；不是 transcript 消息，也不代表 run 已启动。 */
export interface TuiQueuedPrompt {
  readonly id: string;
  readonly text: string;
  readonly imageCount: number;
  readonly status: "queued" | "sending" | "steered";
}

export interface TuiState {
  view: ConversationView;
  /** 压缩边界来自 conversation snapshot，只用于 TUI 展示。 */
  compactionBoundaries: readonly TuiCompactionBoundary[];
  /** 手动 `/compact` 正在等待首帧 snapshot；与 run phase 分开。 */
  compactionActive: boolean;
  /** 当前 transcript 所属会话；presence 与目标切换都以此判定活动会话。 */
  activeConversationId?: string;
  /** 全部已注册会话的展示投影；后台 pill 与 `/sessions` 共用。 */
  sessions: readonly TuiSessionPresence[];
  phase: TuiRunPhase;
  /** 已交给 host、尚未开始 run 的 turn 数量；不包含正在提交的第一项。 */
  queued: number;
  queuedPrompts: readonly TuiQueuedPrompt[];
  modelLabel: string;
  modelConfigured: boolean;
  /** 统一推理强度的展示名；缺省表示未指定/远程未暴露。 */
  reasoningLabel?: string;
  authAvailable: boolean;
  authSignedIn: boolean;
  authAccount?: string;
  setupStep?: TuiSetupStep;
  /** 非空时输入框按 secret 处理，用于 /connect 连接码等一次性隐藏输入。 */
  secretPrompt?: string;
  /** 活动执行目标；缺省表示本机，状态行只显示 workspace。 */
  targetLabel?: string;
  targetWorkspaceRoot?: string;
  localError?: string;
  notifications: TuiNotificationState;
  panel?: TuiPanel;
}

type Listener = () => void;

/** 单一 writer：snapshot、durable 帧与 live 增量都只经过这里更新 TUI state。 */
export class TuiViewStore {
  private state: TuiState = {
    view: EMPTY_CONVERSATION_VIEW,
    compactionBoundaries: [],
    compactionActive: false,
    sessions: [],
    phase: "idle",
    queued: 0,
    queuedPrompts: [],
    modelLabel: "",
    modelConfigured: false,
    authAvailable: false,
    authSignedIn: false,
    notifications: EMPTY_NOTIFICATION_STATE,
  };
  private readonly listeners = new Set<Listener>();
  private reader?: TuiFrameReader;
  private pendingLive: LiveFrame[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private notificationTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;
  private records = new Map<string, PresenceRecord>();
  /** 每会话已消费的 durable `seq`；只用于 presence 去重，不参与视图折叠。 */
  private readonly presenceSeq = new Map<string, number>();
  private syncing = false;
  private resync = false;

  constructor(reader?: TuiFrameReader) {
    this.reader = reader;
  }

  readonly subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): TuiState => this.state;

  /** 执行目标切换时换用对应 host 的帧重读口；不另存目标状态。 */
  setFrameReader(reader: TuiFrameReader | undefined): void {
    this.reader = reader;
  }

  initialize(snapshot: ConversationSnapshot): void {
    this.flushLive();
    const sessions = this.enterConversation(snapshot);
    if (snapshot.lastSeq < this.state.view.lastSeq) {
      // 重放的旧快照不改视图，但会话身份仍要切换，后续帧不能继续落到上一个会话。
      this.setState({
        ...this.state,
        activeConversationId: snapshot.conversationId,
        sessions,
      });
      return;
    }
    this.pendingLive = [];
    this.setState({
      ...this.state,
      activeConversationId: snapshot.conversationId,
      sessions,
      view: applyConversationSnapshot(EMPTY_CONVERSATION_VIEW, snapshot),
      compactionBoundaries: boundariesFromSnapshot(snapshot, []),
      compactionActive: false,
      localError: undefined,
    });
    this.resync = true;
    void this.syncFrames();
  }

  /** 切到另一会话：先丢弃旧视图的游标与增量，再接收目标会话快照。 */
  switchConversation(snapshot: ConversationSnapshot): void {
    if (this.disposed) return;
    this.flushLive();
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.pendingLive = [];
    this.resync = false;
    this.setState({
      ...this.state,
      activeConversationId: snapshot.conversationId,
      sessions: this.enterConversation(snapshot),
      view: applyConversationSnapshot(EMPTY_CONVERSATION_VIEW, snapshot),
      compactionBoundaries: boundariesFromSnapshot(snapshot, []),
      compactionActive: false,
      phase: "idle",
      queued: 0,
      queuedPrompts: [],
      localError: undefined,
    });
    this.resync = true;
    void this.syncFrames();
  }

  /** 切到尚未打开会话的目标：清掉旧 transcript 游标，等待新的 initialize。 */
  clearConversation(): void {
    if (this.disposed) return;
    this.flushLive();
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.pendingLive = [];
    this.resync = false;
    this.setState({
      ...this.state,
      activeConversationId: undefined,
      sessions: this.presenceList(),
      view: EMPTY_CONVERSATION_VIEW,
      compactionBoundaries: [],
      compactionActive: false,
      phase: "idle",
      queued: 0,
      queuedPrompts: [],
      localError: undefined,
    });
  }

  applySnapshot(snapshot: ConversationSnapshot): void {
    if (this.disposed || snapshot.conversationId !== this.state.activeConversationId) return;
    this.flushLive();
    if (snapshot.lastSeq < this.state.view.lastSeq) return;
    // snapshot 已包含此前全部文本与事实，残留的 live 增量不得再叠加。
    this.pendingLive = [];
    const record = this.records.get(snapshot.conversationId);
    if (record !== undefined) record.title ??= sessionTitleOfMessages(snapshot.messages);
    this.setState({
      ...this.state,
      sessions: this.presenceList(),
      view: applyConversationSnapshot(this.state.view, snapshot),
      compactionBoundaries: boundariesFromSnapshot(snapshot, this.state.compactionBoundaries),
      localError: undefined,
    });
    this.resync = true;
    void this.syncFrames();
  }

  /** 折叠一条 durable 事实帧；presence 先消费全部会话，缺口交给整段重读。 */
  applyFrame(frame: SessionFrame): void {
    if (this.disposed) return;
    this.trackFrame(frame);
    if (frame.sessionId !== this.state.activeConversationId) return;
    this.foldFrame(frame);
    if (this.resync) void this.syncFrames();
  }

  /** 收集 live 增量，按帧批量刷新，避免每个 delta 触发一次渲染。 */
  applyLiveFrame(frame: LiveFrame): void {
    if (this.disposed || frame.sessionId !== this.state.activeConversationId) return;
    this.pendingLive.push(frame);
    if (this.pendingLive.length >= TUI_LIVE_QUEUE_MAX) {
      this.flushLive();
      return;
    }
    this.scheduleFlush();
  }

  /** `/clear` 后以空视图重建，避免旧 transcript 通过 snapshot 合并规则残留。 */
  reset(snapshot: ConversationSnapshot): void {
    if (this.disposed) return;
    this.flushLive();
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.pendingLive = [];
    this.resync = false;
    this.clearNotificationTimer();
    this.setState({
      ...this.state,
      activeConversationId: snapshot.conversationId,
      sessions: this.enterConversation(snapshot),
      view: applyConversationSnapshot(EMPTY_CONVERSATION_VIEW, snapshot),
      compactionBoundaries: [],
      compactionActive: false,
      phase: "idle",
      queued: 0,
      queuedPrompts: [],
      localError: undefined,
      notifications: EMPTY_NOTIFICATION_STATE,
    });
    this.resync = true;
    void this.syncFrames();
  }

  setQueuedPrompts(queuedPrompts: readonly TuiQueuedPrompt[]): void {
    const queued = queuedPrompts.filter((prompt) => prompt.status === "queued").length;
    if (this.state.queued === queued && sameQueuedPrompts(this.state.queuedPrompts, queuedPrompts))
      return;
    this.setState({ ...this.state, queued, queuedPrompts });
  }

  /**
   * 控制器全量发布每会话运行事实。
   *
   * 标题、终态与 attention 是 durable 事实，保留；未列出的会话连同 `seq` 游标一起移除，
   * 避免已关闭会话继续出现在后台计数里。
   */
  setSessionRuntimes(facts: readonly TuiSessionRuntimeFact[]): void {
    if (this.disposed) return;
    const next = new Map<string, PresenceRecord>();
    for (const fact of facts) {
      const previous = this.records.get(fact.conversationId);
      next.set(fact.conversationId, {
        conversationId: fact.conversationId,
        status: fact.status,
        queued: fact.queued,
        ...(fact.startedAt === undefined ? {} : { startedAt: fact.startedAt }),
        ...(previous?.openTurnId === undefined ? {} : { openTurnId: previous.openTurnId }),
        ...(previous?.title === undefined ? {} : { title: previous.title }),
        ...(previous?.outcome === undefined ? {} : { outcome: previous.outcome }),
        ...(previous?.activity === undefined ? {} : { activity: previous.activity }),
        attention: previous?.attention ?? false,
      });
    }
    for (const conversationId of this.presenceSeq.keys()) {
      if (!next.has(conversationId)) this.presenceSeq.delete(conversationId);
    }
    this.records = next;
    this.publishPresence();
  }

  /** 单个会话的当前 presence；容量决策只读它，不新增第二份运行事实。 */
  sessionPresence(conversationId: string): TuiSessionPresence | undefined {
    const record = this.records.get(conversationId);
    return record === undefined ? undefined : presenceOf(record);
  }

  /** 运行期失败没有 `turn-end` 帧，同样进入 presence，供后台计数展示。 */
  noteSessionFailure(conversationId: string): void {
    if (this.disposed) return;
    const record = this.records.get(conversationId);
    if (record === undefined) return;
    record.outcome = "failed";
    record.attention = true;
    record.activity = undefined;
    this.publishPresence();
  }

  setModelLabel(modelLabel: string): void {
    if (this.state.modelLabel === modelLabel) return;
    this.setState({ ...this.state, modelLabel });
  }

  setModelConfigured(modelConfigured: boolean): void {
    if (this.state.modelConfigured === modelConfigured) return;
    this.setState({ ...this.state, modelConfigured });
  }

  /** 状态行推理强度；传 undefined 表示未指定或该目标不暴露。 */
  setReasoningLabel(reasoningLabel: string | undefined): void {
    if (this.state.reasoningLabel === reasoningLabel) return;
    this.setState({ ...this.state, reasoningLabel });
  }

  setAuthAvailable(authAvailable: boolean): void {
    if (this.state.authAvailable === authAvailable) return;
    this.setState({ ...this.state, authAvailable });
  }

  setAuthStatus(status: { signedIn: boolean; account: string | null }): void {
    const account = status.account ?? undefined;
    if (this.state.authSignedIn === status.signedIn && this.state.authAccount === account) return;
    this.setState({ ...this.state, authSignedIn: status.signedIn, authAccount: account });
  }

  setSetupStep(setupStep: TuiSetupStep | undefined): void {
    if (this.state.setupStep === setupStep) return;
    this.setState({ ...this.state, setupStep });
  }

  /** 一次性隐藏输入提示；命令层负责在收到输入后清除。 */
  setSecretPrompt(secretPrompt: string | undefined): void {
    if (this.state.secretPrompt === secretPrompt) return;
    this.setState({ ...this.state, secretPrompt });
  }

  /** 活动目标展示；传 undefined 回到本机（状态行只显示本地 workspace）。 */
  setTarget(target: { readonly label: string; readonly workspaceRoot: string } | undefined): void {
    const label = target?.label;
    const workspaceRoot = target?.workspaceRoot;
    if (this.state.targetLabel === label && this.state.targetWorkspaceRoot === workspaceRoot)
      return;
    this.setState({ ...this.state, targetLabel: label, targetWorkspaceRoot: workspaceRoot });
  }

  /** 通知唯一入口：同 key 替换，immediate 插队，其余进入队列。 */
  notify(notification: TuiNotification): void {
    const previous = this.state.notifications;
    const next = addNotification(previous, notification);
    if (next === previous) return;
    this.setState({ ...this.state, notifications: next });
    if (next.current !== previous.current) this.startNotificationTimer();
  }

  dismissNotification(key: string): void {
    const previous = this.state.notifications;
    const next = removeNotification(previous, key);
    if (next === previous) return;
    this.setState({ ...this.state, notifications: next });
    if (next.current !== previous.current) this.startNotificationTimer();
  }

  clearError(): void {
    if (this.state.localError === undefined) return;
    this.setState({ ...this.state, localError: undefined });
  }

  setPanel(panel: TuiPanel | undefined): void {
    if (this.state.panel === panel) return;
    this.setState({ ...this.state, panel });
  }

  /** 应用已收集的 live 增量；snapshot 到达前它们是唯一的文本来源。 */
  flushLive(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.pendingLive.length === 0) return;
    const pending = this.pendingLive;
    this.pendingLive = [];
    let view = this.state.view;
    for (const frame of pending) view = overlayLiveFrame(view, frame);
    if (view === this.state.view) return;
    this.setState({ ...this.state, view });
  }

  beginCompaction(): void {
    this.flushLive();
    this.setState({ ...this.state, compactionActive: true, localError: undefined });
  }

  finishCompaction(): void {
    this.flushLive();
    this.setState({ ...this.state, compactionActive: false });
  }

  beginRun(): void {
    this.flushLive();
    this.setState({ ...this.state, phase: "running", localError: undefined });
  }

  markCancelling(): void {
    this.setState({ ...this.state, phase: "cancelling" });
  }

  finishRun(): void {
    this.flushLive();
    this.setState({ ...this.state, phase: "idle" });
  }

  fail(message: string): void {
    this.flushLive();
    this.setState({ ...this.state, localError: message });
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.clearNotificationTimer();
    this.pendingLive = [];
    this.resync = false;
    this.records.clear();
    this.presenceSeq.clear();
    this.listeners.clear();
  }

  private startNotificationTimer(): void {
    this.clearNotificationTimer();
    const current = this.state.notifications.current;
    if (current === null) return;
    const timeoutMs = notificationTimeoutMs(current);
    if (timeoutMs === null) return;
    this.notificationTimer = setTimeout(() => {
      this.notificationTimer = undefined;
      this.advanceNotification();
    }, timeoutMs);
  }

  private advanceNotification(): void {
    const previous = this.state.notifications;
    const next = promoteNext({ current: null, queue: previous.queue });
    this.setState({ ...this.state, notifications: next });
    this.startNotificationTimer();
  }

  private clearNotificationTimer(): void {
    if (this.notificationTimer === undefined) return;
    clearTimeout(this.notificationTimer);
    this.notificationTimer = undefined;
  }

  private scheduleFlush(): void {
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.flushLive();
    }, TUI_LIVE_BATCH_MS);
  }

  private foldFrame(frame: SessionFrame): void {
    const view = this.state.view;
    if (frame.seq <= view.lastSeq) return;
    if (frame.seq !== view.lastSeq + 1) {
      this.resync = true;
      return;
    }
    const next = foldConversationFrame(view, frame);
    if (next === view) return;
    this.setState({ ...this.state, view: next });
  }

  /** 切到某会话：清除它的 attention，并用快照补齐尚未见过的标题。 */
  private enterConversation(snapshot: ConversationSnapshot): readonly TuiSessionPresence[] {
    const record = this.records.get(snapshot.conversationId);
    if (record !== undefined) {
      record.attention = false;
      record.title ??= sessionTitleOfMessages(snapshot.messages);
    }
    return this.presenceList();
  }

  private presenceList(): readonly TuiSessionPresence[] {
    return [...this.records.values()].map(presenceOf);
  }

  private publishPresence(): void {
    const sessions = this.presenceList();
    if (samePresence(this.state.sessions, sessions)) return;
    this.setState({ ...this.state, sessions });
  }

  /** presence 先消费全部会话的 durable 帧；活动视图折叠仍只看活动会话。 */
  private trackFrame(frame: SessionFrame): void {
    const fact = presenceFrameOf(frame);
    const seen = this.presenceSeq.get(fact.conversationId);
    if (seen !== undefined && fact.seq <= seen) return;
    this.presenceSeq.set(fact.conversationId, fact.seq);
    // 未注册会话（例如同一远程 host 的其他客户端）不进入本端 presence。
    const record = this.records.get(fact.conversationId);
    if (record === undefined) return;
    switch (fact.kind) {
      case "user":
        record.attention = false;
        if (fact.title !== undefined) record.title ??= fact.title;
        if (fact.turnId !== undefined) record.openTurnId = fact.turnId;
        record.activity = fact.activity;
        break;
      case "turn-progress":
        record.openTurnId = fact.turnId;
        record.activity = fact.activity;
        break;
      case "turn-end":
        if (fact.turnId === undefined || record.openTurnId === fact.turnId) {
          record.openTurnId = undefined;
        }
        record.activity = undefined;
        record.outcome = fact.outcome;
        if (fact.conversationId !== this.state.activeConversationId && fact.outcome !== "aborted") {
          record.attention = true;
          this.notifyBackgroundTurnEnd(record, fact.errorText);
        }
        break;
      case "other":
        return;
    }
    this.publishPresence();
  }

  private notifyBackgroundTurnEnd(record: PresenceRecord, errorText?: string): void {
    if (record.outcome !== "completed" && record.outcome !== "failed") return;
    const title = presenceTitle(record);
    const completed = record.outcome === "completed";
    const text = completed
      ? `后台会话「${title}」已完成。`
      : errorText === undefined
        ? `后台会话「${title}」失败。`
        : `后台会话「${title}」失败：${errorText}`;
    this.notify({
      key: `session-turn-end:${record.conversationId}`,
      text,
      tone: completed ? "success" : "error",
    });
  }

  /** durable 缺口只重读，不在本地推演：读取失败保留标记，下一次帧到达再试。 */
  private async syncFrames(): Promise<void> {
    if (this.syncing || !this.resync || this.disposed) return;
    const conversationId = this.state.activeConversationId;
    const reader = this.reader;
    if (conversationId === undefined || reader === undefined) return;
    this.syncing = true;
    try {
      while (this.resync && !this.disposed) {
        this.resync = false;
        const frames = await reader.readFrames(conversationId, this.state.view.lastSeq);
        if (this.state.activeConversationId !== conversationId) return;
        for (const frame of frames) this.foldFrame(frame);
      }
    } catch (error) {
      this.resync = true;
      console.error("[tui] failed to read session frames", error);
    } finally {
      this.syncing = false;
    }
  }

  private setState(next: TuiState): void {
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}

/** presence 的内存形状：运行事实由控制器全量覆盖，其余字段由 durable 帧推进。 */
interface PresenceRecord {
  readonly conversationId: string;
  status: TuiSessionRunStatus;
  queued: number;
  startedAt?: number;
  openTurnId?: string;
  title?: string;
  outcome?: TurnOutcome;
  activity?: string;
  attention: boolean;
}

/** 单个 presence 记录的展示投影：提升的 Turn 在这里折算成 running。 */
function presenceOf(record: PresenceRecord): TuiSessionPresence {
  // 本地队列已空但 agent 侧 Turn 仍在（提升的 steer）时，帧事实把它算作 running。
  const status: TuiSessionRunStatus =
    record.openTurnId !== undefined && record.status === "idle" ? "running" : record.status;
  return {
    conversationId: record.conversationId,
    status,
    queued: record.queued,
    ...(record.startedAt === undefined ? {} : { startedAt: record.startedAt }),
    ...(record.title === undefined ? {} : { title: record.title }),
    ...(record.outcome === undefined ? {} : { outcome: record.outcome }),
    ...(record.activity === undefined ? {} : { activity: record.activity }),
    attention: record.attention,
  };
}

function sameQueuedPrompts(a: readonly TuiQueuedPrompt[], b: readonly TuiQueuedPrompt[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (prompt, index) =>
        prompt.id === b[index]?.id &&
        prompt.text === b[index]?.text &&
        prompt.imageCount === b[index]?.imageCount &&
        prompt.status === b[index]?.status,
    )
  );
}

function boundariesFromSnapshot(
  snapshot: ConversationSnapshot,
  current: readonly TuiCompactionBoundary[],
): readonly TuiCompactionBoundary[] {
  if (snapshot.contextCompactionBoundaries !== undefined) {
    const previousSides = new Map(current.map((boundary) => [boundary.id, boundary.anchorSide]));
    return snapshot.contextCompactionBoundaries.map((boundary): TuiCompactionBoundary => {
      // 锚点侧在边界首次到达时确定：活跃消息会在压缩后继续增长，回合结束或重启都不改。
      const anchorSide =
        previousSides.get(boundary.id) ??
        (snapshot.activeMessageId === boundary.throughMessageId ? "before" : undefined);
      return {
        id: boundary.id,
        afterMessageId: boundary.throughMessageId,
        ...(anchorSide === undefined ? {} : { anchorSide }),
        summary: boundary.summary,
        summarizedMessages: boundary.summarizedMessages,
        ...(boundary.instructions === undefined ? {} : { instructions: boundary.instructions }),
      };
    });
  }
  // 兼容尚未携带边界列表的旧 snapshot：只在成功状态出现时补一条。
  const next = snapshot.contextCompaction;
  if (next?.state !== "succeeded") return current;
  const id = `compaction:${next.finishedAt ?? next.updatedAt}`;
  if (current.some((boundary) => boundary.id === id)) return current;
  const afterMessageId = snapshot.messages.at(-1)?.id;
  return [...current, { id, ...(afterMessageId === undefined ? {} : { afterMessageId }) }];
}
