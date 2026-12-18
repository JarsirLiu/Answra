import type { AsrSettingsPatch, AsrSettingsView } from "./asr";
import type {
  AgentConnectionState,
  AmbientColorPayload,
  AuthLoginResult,
  AuthStatus,
  BrowserChromeInsets,
  BrowserTabsState,
  BrowserTitleBarTheme,
  BrowserWindowState,
  ContentSize,
  ConversationImage,
  ConversationSelection,
  ConversationSendCommand,
  ConversationSendResponse,
  ConversationSessionPage,
  ConversationSessionScope,
  ConversationSnapshot,
  DesktopAnnouncement,
  InterviewChange,
  InterviewChatOpenResult,
  InterviewChatRole,
  InterviewInputSignal,
  InterviewIntakeOpenResult,
  InterviewOnboardingPatch,
  InterviewOnboardingState,
  InterviewPcmFrame,
  InterviewProjectAddRequest,
  InterviewResumeImportRequest,
  InterviewResumePickResult,
  InterviewStageRequest,
  PetAction,
  PetActorDelta,
  PetActorReport,
  PetOverlayView,
  PetReleaseRequest,
  PetScene,
  PetSceneIntent,
  PetSettings,
  PetSpeech,
  PetSpeechDraft,
  RegionCaptureOptions,
  RemoteHostConnectResult,
  RemoteHostStatus,
  ReplyBarAction,
  ReplyBarPlacement,
  ReplyBarState,
  ScreenshotResult,
  SurfaceActionEvent,
  SurfaceWindowState,
  UpdateInstallResult,
  UpdateStatus,
  WorkspaceChangeSet,
  WorkspaceCreateRequest,
  WorkspaceFileContent,
  WorkspaceNode,
} from "./channels";
import type {
  ModelCatalogRequest,
  ModelCatalogView,
  ModelSettings,
  ModelSettingsView,
  SavedModelTarget,
} from "./model/contracts";
import type {
  BotSummary,
  BrowserTabId,
  LiveFrame,
  ManualCompactionResult,
  SessionFrame,
} from "./schema";
import type { ComputerGuideState } from "./schema/computer";
import type { SurfacePresetId } from "./surfaces";
import type {
  TtsAudioFrame,
  TtsFailureEvent,
  TtsSettingsPatch,
  TtsSettingsView,
  TtsSpeakRequest,
  TtsStopPayload,
} from "./tts";

/**
 * 悬浮条窗口的内容面板标识。
 *
 * `closed` 表示只显示悬浮导航条；其余值为打开的内容面板。
 * 面板只决定渲染器画什么，窗口大小由渲染器测量后经
 * `fitContent` 上报（见 channels.ts 的 FitContent 频道）。
 */
export type OverlayMode = "closed" | "chat" | "interview" | "notes" | "settings";

/** 渲染进程暴露给 UI 的桌面平台桥（由 preload 注入，测试可 mock）。 */
export interface DesktopBridge {
  /** Whether this renderer belongs to a packaged desktop application. */
  isPackaged?: boolean;
  /**
   * 面试对话（含语音输入与朗读）是否可用。由发布清单的 `interview` 功能位决定：
   * 开发态与浏览器预览始终可用；打包态仅在包含该功能的 profile（当前为 full）可用。
   * 浏览器预览/测试环境可未实现，调用方需按缺省可用处理。
   */
  interviewAvailable?: boolean;
  /** 上报外壳内容尺寸，主进程据此调整窗口大小。 */
  fitContent: (size: ContentSize) => void;
  /** 退出应用；悬浮条是唯一入口，不保留后台进程或托盘。 */
  close: () => void;
  /** Syncs task state to the separately protected reply window. */
  setReplyBarState?: (state: ReplyBarState | null) => void;
  /** Measures the detached reply window without resizing the toolbar HWND. */
  fitReplyBar?: (size: ContentSize) => void;
  onReplyBarPlacement?: (listener: (placement: ReplyBarPlacement) => void) => () => void;
  /** Routes reply window controls back to the state owning renderer. */
  sendReplyBarAction?: (action: ReplyBarAction) => void;
  onReplyBarAction?: (listener: (action: ReplyBarAction) => void) => () => void;
  onReplyBarState?: (listener: (state: ReplyBarState) => void) => () => void;
  /** Requests the latest workflow snapshot after the reply renderer subscribes. */
  requestReplyBarState?: () => void;
  // ---- 浏览器浮窗（独立可聚焦窗口；浏览器预览/测试环境可未实现） ----
  /** 打开或聚焦浏览器浮窗。 */
  openBrowserWindow?: () => Promise<{ opened: boolean }>;
  /** 浏览器浮窗渲染器订阅当前页面事实。 */
  onBrowserState?: (listener: (state: BrowserWindowState) => void) => () => void;
  /** 浏览器浮窗渲染器就绪后请求初始状态。 */
  requestBrowserState?: () => void;
  /** 浏览器浮窗渲染器请求关闭（隐藏）窗口。 */
  closeBrowserWindow?: () => void;
  /** 浏览器浮窗渲染器请求导航；非法地址由主进程拒绝。 */
  navigateBrowser?: (url: string) => void;
  browserBack?: () => void;
  browserForward?: () => void;
  browserReload?: () => void;
  /** 切换遮蔽式全屏；隐身模式下被拒绝，blocked=true。 */
  toggleBrowserFullscreen?: () => Promise<{ blocked: boolean }>;
  /** 浏览器浮窗渲染器订阅标签条事实；不含页面正文。 */
  onBrowserTabs?: (listener: (state: BrowserTabsState) => void) => () => void;
  /** 新建标签页；达到上限时主进程拒绝。 */
  newBrowserTab?: (url?: string) => void;
  /** 关闭指定标签页；关闭最后一个标签页等同隐藏窗口。 */
  closeBrowserTab?: (tabId: BrowserTabId) => void;
  /** 切换活动标签页。 */
  selectBrowserTab?: (tabId: BrowserTabId) => void;

  /** 把标签拖动到目标下标；顺序规则由 agent 持有，desktop 只应用结果。 */
  moveBrowserTab?: (tabId: BrowserTabId, toIndex: number) => void;

  /** 为指定标签打开原生右键菜单（新建 / 刷新 / 复制链接 / 关闭）。 */
  showBrowserTabMenu?: (tabId: BrowserTabId) => void;
  /** 上报 chrome 实际占用的边距；浏览器预览/测试环境可未实现。 */
  setBrowserChromeInsets?: (insets: BrowserChromeInsets) => void;
  /** 同步标题栏叠层颜色；浏览器预览/测试环境可未实现。 */
  setBrowserTitleBarTheme?: (theme: BrowserTitleBarTheme) => void;
  // ---- 声明式浮窗（产品内置 preset；浏览器预览/测试环境可未实现） ----
  /** 产品代码请求主进程显示一个内置浮窗。 */
  showSurface?: (presetId: SurfacePresetId) => Promise<{ shown: boolean }>;
  /** 浮窗渲染器订阅当前内容。 */
  onSurfaceState?: (listener: (state: SurfaceWindowState) => void) => () => void;
  /** 浮窗渲染器就绪后请求当前内容。 */
  requestSurfaceState?: () => void;
  /** 浮窗渲染器请求关闭当前浮窗。 */
  dismissSurface?: () => void;
  /** 浮窗渲染器上报按钮动作。 */
  sendSurfaceAction?: (actionId: string) => void;
  /** 浮窗渲染器上报内容尺寸。 */
  fitSurface?: (size: ContentSize) => void;
  /** 主窗口订阅被转发的浮窗动作。 */
  onSurfaceAction?: (listener: (event: SurfaceActionEvent) => void) => () => void;
  // ---- 桌面形象（桌宠；浏览器预览/测试环境可未实现） ----
  /** 主窗口上报一个工位的占用与状态；主进程盖章 revision 后转发 pet 窗口。 */
  reportPetActor?: (report: PetActorReport) => void;
  /** 主窗口解除占用；不带 conversationId 表示工位下线。 */
  releasePetActor?: (request: PetReleaseRequest) => void;
  /** 主窗口声明主 actor；main 不知道当前产品模式，选择规则只在 renderer。 */
  setPetSceneIntent?: (intent: PetSceneIntent) => void;
  /** 主窗口上报一段气泡文本；main 盖章 revision 后转发 pet 窗口。 */
  sendPetSpeech?: (draft: PetSpeechDraft) => void;
  /** 读取桌宠开关。 */
  getPetSettings?: () => Promise<PetSettings>;
  /** 切换桌宠开关；返回主进程确认后的设置。 */
  setPetEnabled?: (enabled: boolean) => Promise<PetSettings>;
  /** 订阅桌宠开关变化。 */
  onPetSettings?: (listener: (settings: PetSettings) => void) => () => void;
  /** pet 窗口订阅完整场景快照。 */
  onPetScene?: (listener: (scene: PetScene) => void) => () => void;
  /** pet 窗口订阅单个工位增量。 */
  onPetActor?: (listener: (delta: PetActorDelta) => void) => () => void;
  /** pet 窗口订阅气泡文本。 */
  onPetSpeech?: (listener: (speech: PetSpeech) => void) => () => void;
  /** pet 窗口就绪后请求当前场景。 */
  requestPetState?: () => void;
  /** pet 窗口发起白名单动作。 */
  sendPetAction?: (action: PetAction) => void;
  /** 主窗口订阅 pet 动作（如聚焦工位、截图提问）。 */
  onPetAction?: (listener: (action: PetAction) => void) => () => void;
  /** pet 窗口切换透明区域点击穿透。 */
  setPetPassthrough?: (ignore: boolean) => void;
  /** pet 窗口开始/结束手动拖动；main 按系统光标移动并持久化位置。 */
  setPetDragging?: (active: boolean) => void;
  /** pet-overlay 浮层就绪后请求当前视图。 */
  requestPetOverlayState?: () => void;
  /** pet-overlay 浮层订阅 main 推来的气泡/入口/几何视图。 */
  onPetOverlayView?: (listener: (view: PetOverlayView) => void) => () => void;
  /** pet-overlay 浮层发起白名单动作，与宠物窗口动作走同一条路由。 */
  sendPetOverlayAction?: (action: PetAction) => void;
  /** pet-overlay 浮层请求收起入口（Esc），由 main 统一改状态。 */
  dismissPetOverlay?: () => void;
  /**
   * 切换会议隐身。开启后，系统支持的捕获路径会排除本应用窗口，
   * 且应用从任务栏/Dock 与 Alt+Tab/Cmd+Tab 中隐藏；用户自身屏幕上仍正常可见。
   * 实际捕获行为由操作系统和捕获应用决定，不能覆盖忽略窗口排除标志的捕获路径。
   * 浏览器预览/测试环境可未实现。
   */
  setStealth?: (value: boolean) => void;
  /**
   * 查询当前系统是否可靠支持会议隐身（内容保护）。
   * 旧 Windows（build < 19041）与 Linux 会返回 false。
   * 浏览器预览/测试环境可未实现，调用方需判空。
   */
  getStealthSupport?: () => Promise<boolean>;
  /**
   * 在系统浏览器打开一个 https 链接（例如厂商的 API Key 页面）。
   * 只接受 https；浏览器预览/测试环境可未实现，调用方需判空。
   */
  openExternal?: (url: string) => Promise<void>;
  /**
   * 发起区域截图：主进程弹出全屏框选 overlay，用户拖拽选区后返回该区域的
   * PNG data URL；用户取消或截图失败时返回 ok=false（含原因）。
   * 浏览器预览/测试环境可未实现，调用方需判空。
   */
  startRegionCapture?: (options?: RegionCaptureOptions) => Promise<ScreenshotResult>;
  /**
   * 订阅背景主色推送（变色龙）；返回取消订阅函数。
   * 浏览器预览/测试环境可未实现，调用方需判空。
   */
  onAmbientColor?: (listener: (payload: AmbientColorPayload) => void) => () => void;
  /** 按用户设置启停主进程变色龙屏幕采样。 */
  setAmbientFollow?: (value: boolean) => void;
  getConversationSnapshot?: (conversationId: string) => Promise<ConversationSnapshot>;
  /** Lists selectable Bots; absent in browser preview/test environments. */
  listBots?: () => Promise<BotSummary[]>;
  /** 列出已落盘会话摘要；scope 缺省由宿主决定。 */
  listConversationSessions?: (query?: {
    scope?: ConversationSessionScope;
    cursor?: string;
    limit?: number;
  }) => Promise<ConversationSessionPage>;
  /** 删除一个已落盘会话；活动 run 中的会话由宿主拒绝。 */
  deleteConversationSession?: (conversationId: string) => Promise<void>;
  createConversation?: (
    conversationId: string,
    selection?: ConversationSelection,
  ) => Promise<ConversationSnapshot>;
  /** 清空会话消息（仅空闲会话生效），返回清空后的权威 snapshot。 */
  clearConversationMessages?: (conversationId: string) => Promise<ConversationSnapshot>;
  /** 手动压缩空闲会话的上下文，返回显式结果与权威 snapshot。 */
  compactConversation?: (
    conversationId: string,
    instructions?: string,
  ) => Promise<{ result: ManualCompactionResult; snapshot: ConversationSnapshot }>;
  /** 按 durable `seq` 读取可重放事实帧；客户端按 `seq` 幂等折叠并补齐缺口。 */
  readSessionFrames?: (conversationId: string, afterSeq: number) => Promise<SessionFrame[]>;
  sendConversationMessage?: (command: ConversationSendCommand) => Promise<ConversationSendResponse>;
  getConversationQueuePosition?: (
    conversationId: string,
    queueId: string,
  ) => Promise<number | undefined>;
  waitForConversationQueue?: (
    conversationId: string,
    queueId: string,
  ) => Promise<{ queueId: string; turnId?: string; outcome: "completed" | "failed" | "aborted" }>;
  appendConversationUserMessage?: (
    conversationId: string,
    text: string,
  ) => Promise<ConversationSnapshot>;
  /** 面试会话传显式 role，避免 Agent 侧按 activeAgentId 猜领域。 */
  cancelTurn?: (conversationId: string, turnId: string, role?: InterviewChatRole) => void;
  /** 订阅 durable 事实帧；客户端按 `seq` 幂等折叠。 */
  onSessionFrame?: (listener: (frame: SessionFrame) => void) => () => void;
  /** 订阅 live 增量帧；允许丢失，不参与重放。 */
  onLiveFrame?: (listener: (frame: LiveFrame) => void) => () => void;
  /** Receives an authoritative transcript snapshot after an Agent-owned transcript write. */
  onConversationSnapshot?: (listener: (snapshot: ConversationSnapshot) => void) => () => void;
  /** 读取当前 Agent worker 连接状态；浏览器预览/测试环境可未实现。 */
  getConnectionState?: () => Promise<AgentConnectionState>;
  /** 订阅 Agent worker 连接状态变更；返回取消订阅函数。 */
  onConnectionState?: (listener: (state: AgentConnectionState) => void) => () => void;
  // ---- 桌面远程 host（PC/移动端 controller 连接本机 Agent）----
  getRemoteHostStatus?: () => Promise<RemoteHostStatus>;
  connectRemoteHost?: () => Promise<RemoteHostConnectResult>;
  disconnectRemoteHost?: () => Promise<RemoteHostStatus>;
  onRemoteHostStatus?: (listener: (status: RemoteHostStatus) => void) => () => void;
  // ---- 模型来源（本地自定义端点 / 云端订阅；可选，实现由 preload 注入） ----
  /** 读取当前模型来源与本地端点摘要（不含 API Key）。 */
  getModelSettings?: () => Promise<ModelSettingsView>;
  /** 切换模型来源并保存本地端点；`apiKey` 留空表示沿用已保存的值。 */
  saveModelSettings?: (settings: ModelSettings) => Promise<ModelSettingsView>;
  /** 切换到已保存的厂商配置；只按身份激活，不提交端点或 Key。 */
  activateModelSaved?: (target: SavedModelTarget) => Promise<ModelSettingsView>;
  /** 仅在渲染层需要明文时读取本机保存的 API Key。 */
  revealModelApiKey?: () => Promise<{ apiKey: string | null }>;
  /** 从当前端点读取 `/models`；只读候选，不保存任何字段。 */
  listModelIds?: (request: ModelCatalogRequest) => Promise<ModelCatalogView>;
  /** 清除本地端点与 Key，恢复云端订阅。 */
  clearModelSettings?: () => Promise<ModelSettingsView>;
  startInterview?: (
    conversationId: string,
    role?: InterviewChatRole,
  ) => Promise<{ sessionId: string }>;
  sendInterviewMessage?: (
    conversationId: string,
    text: string,
  ) => Promise<{ turnId: string; snapshot: ConversationSnapshot }>;
  /** 读取演练会话的权威 snapshot；省略 ID 时使用固定演练会话。 */
  getInterviewRehearsalSnapshot?: (conversationId?: string) => Promise<ConversationSnapshot>;
  /** 打开演练会话；空会话由面试官 Bot 先问一个问题。 */
  openInterviewRehearsal?: (conversationId?: string) => Promise<InterviewChatOpenResult>;
  /** 显式开始演练：建立/恢复会话，并由面试官发起开场；进入面板本身不会调用。 */
  beginInterviewRehearsal?: (
    conversationId: string,
    /** 由资料整理交接过来的重点；只进入开场模型请求，不写 transcript。 */
    handoff?: string,
  ) => Promise<InterviewChatOpenResult>;
  /** 打开辅助会话；空会话由教练 Bot 先给出使用说明。 */
  openInterviewAssist?: (conversationId?: string) => Promise<InterviewChatOpenResult>;
  /** 发送辅助模式的面试官问题，由教练 Bot 给出回答建议。 */
  sendInterviewAssistMessage?: (
    text: string,
    conversationId?: string,
  ) => Promise<{ turnId: string; snapshot: ConversationSnapshot }>;
  /** 读取辅助会话的权威 snapshot；省略 ID 时使用固定辅助会话。 */
  getInterviewAssistSnapshot?: (conversationId?: string) => Promise<ConversationSnapshot>;
  /** 新建可在面试面板进入的会话；演练重新开场，辅助保持空白。 */
  newInterviewConversation?: (
    conversationId: string,
    role: InterviewChatRole,
  ) => Promise<InterviewChatOpenResult>;
  /** 清空当前面试会话消息；不删会话、不改另一模式、不弹确认。 */
  clearInterviewConversation?: (
    conversationId: string,
    role: InterviewChatRole,
  ) => Promise<ConversationSnapshot>;
  /** 按显式角色列出面试历史；两个子模式各自分页，不混列。 */
  listInterviewSessions?: (
    role: InterviewChatRole,
    query?: { cursor?: string; limit?: number },
  ) => Promise<ConversationSessionPage>;
  /** 删除一条面试历史会话；activity 中的会话由 Agent 拒绝。 */
  deleteInterviewSession?: (conversationId: string, role: InterviewChatRole) => Promise<void>;
  /** 打开固定 intake 会话；空会话会启动一次开场回复，已有内容只返回快照。 */
  openInterviewIntake?: () => Promise<InterviewIntakeOpenResult>;
  /** 发送 intake 对话消息（文本与粘贴图片）；conversation ID 由主进程固定，不暴露给 renderer。 */
  sendInterviewIntakeMessage?: (
    text: string,
    images: ConversationImage[],
  ) => Promise<{ turnId: string; snapshot: ConversationSnapshot }>;
  /** 读取 intake 会话的权威 snapshot。 */
  getInterviewIntakeSnapshot?: () => Promise<ConversationSnapshot>;
  stopInterview?: (sessionId: string) => Promise<void>;
  markInterviewCaptureReady?: (sessionId: string) => Promise<void>;
  failInterviewCapture?: (sessionId: string) => Promise<void>;
  sendInterviewPcmFrame?: (frame: InterviewPcmFrame) => void;
  /**
   * 上报采集侧回声证据（麦克风能量与参考解释比例）。
   * 只用于 agent 打断门控；浏览器预览/测试环境可未实现。
   */
  reportInterviewInputSignal?: (signal: InterviewInputSignal) => void;
  onInterviewAudioCredit?: (
    listener: (credit: { sessionId: string; count: number }) => void,
  ) => () => void;
  onInterviewChange?: (listener: (change: InterviewChange) => void) => () => void;
  // ---- 面试首次引导（面试面板内三步；浏览器预览/测试环境可未实现） ----
  /** 读取首次引导状态；未实现时 UI 视为已完成，直接显示演练面板。 */
  getInterviewOnboardingState?: () => Promise<InterviewOnboardingState>;
  /** 主进程弹出系统文件框并记录 .md/.txt/.pdf/.doc/.docx 简历的绝对路径；取消时 state 不变。 */
  pickInterviewResume?: () => Promise<InterviewResumePickResult>;
  /** 导入粘贴的简历文本；主进程写入受管文本文件并记录其路径。 */
  importInterviewResume?: (
    request: InterviewResumeImportRequest,
  ) => Promise<InterviewOnboardingState>;
  /** 保存步骤游标、项目选择和目标岗位；主进程只接受 pending 状态。 */
  updateInterviewOnboarding?: (
    patch: InterviewOnboardingPatch,
  ) => Promise<InterviewOnboardingState>;
  /** 手动添加简历里没有识别到的项目。 */
  addInterviewOnboardingProject?: (
    request: InterviewProjectAddRequest,
  ) => Promise<InterviewOnboardingState>;
  /** 完成引导；之后再次打开面试面板进入面试分身制作态。 */
  completeInterviewOnboarding?: () => Promise<InterviewOnboardingState>;
  /** 跳过引导；不阻断面试入口，之后不再自动弹出引导。 */
  skipInterviewOnboarding?: () => Promise<InterviewOnboardingState>;
  /** 从完成/跳过状态回到可编辑的引导步骤。 */
  reopenInterviewOnboarding?: () => Promise<InterviewOnboardingState>;
  /** 记录用户显式点击「开始面试演练」；之后打开面试直接进演练。 */
  startInterviewRehearsal?: () => Promise<InterviewOnboardingState>;
  /**
   * 订阅主进程推来的阶段状态：演练/辅助 Bot 交接后 `rehearsalStartedAt` 被清空，
   * UI 据此切回资料整理，不自行推演阶段。
   */
  onInterviewOnboardingChanged?: (
    listener: (state: InterviewOnboardingState) => void,
  ) => () => void;
  /**
   * 订阅 Agent 判定的阶段请求：用户明确要求直接开始演练时，renderer 走与按钮
   * 相同的显式开始路径（停采集 → 写阶段 → 新建会话 → 开场）。
   */
  onInterviewStageRequest?: (listener: (request: InterviewStageRequest) => void) => () => void;
  // ---- 语音识别（BYO Key；浏览器预览/测试环境可未实现，调用方需判空） ----
  /** 读取 ASR 设置摘要；真 Key 只以 `hasApiKey` 表示。 */
  getAsrSettings?: () => Promise<AsrSettingsView>;
  /** 保存设置；`provider` 整体替换，`apiKey` 留空表示沿用已保存的 Key。 */
  saveAsrSettings?: (patch: AsrSettingsPatch) => Promise<AsrSettingsView>;
  /** 仅在设置页需要明文时读取某个 provider 的 Key。 */
  revealAsrApiKey?: (providerId: string) => Promise<{ apiKey: string | null }>;
  // ---- 语音合成（BYO Key；浏览器预览/测试环境可未实现，调用方需判空） ----
  /** 读取 TTS 设置摘要；真 Key 只以 `hasApiKey` 表示。 */
  getTtsSettings?: () => Promise<TtsSettingsView>;
  /** 保存设置；`providers` 整体替换，`apiKey` 留空表示沿用已保存的 Key。 */
  saveTtsSettings?: (patch: TtsSettingsPatch) => Promise<TtsSettingsView>;
  /** 仅在设置页需要明文时读取某个 provider 的 Key。 */
  revealTtsApiKey?: (providerId: string) => Promise<{ apiKey: string | null }>;
  /** 手动朗读一条消息；合成结果经 `onTtsAudio` 推送。 */
  speakTts?: (request: TtsSpeakRequest) => Promise<{ accepted: boolean }>;
  /** 停止播放；`conversationId: null` 表示停止全部。 */
  stopTts?: (payload: TtsStopPayload) => void;
  /** 订阅合成好的音频帧；返回取消订阅函数。 */
  onTtsAudio?: (listener: (frame: TtsAudioFrame) => void) => () => void;
  /** 订阅停止信号。 */
  onTtsStopped?: (listener: (payload: TtsStopPayload) => void) => () => void;
  /** 订阅合成失败；渲染层只提示，不弹全局错误。 */
  onTtsFailed?: (listener: (event: TtsFailureEvent) => void) => () => void;
  // ---- 本地工作区（合并笔记本与资料；浏览器预览/测试环境可未实现，调用方需判空） ----
  /** 读取缓存的上一工作区根目录；未选择过时 root 为 null。 */
  getWorkspaceRoot?: () => Promise<{ root: string | null }>;
  /** 弹出系统目录选择框；用户取消时 root 为 null，选择成功即缓存。 */
  pickWorkspaceRoot?: () => Promise<{ root: string | null }>;
  /** 列出根目录下的完整目录树。 */
  listWorkspaceTree?: () => Promise<WorkspaceNode[]>;
  /** 读取根目录内文件（相对路径）。 */
  readWorkspaceFile?: (path: string) => Promise<WorkspaceFileContent>;
  /** 以 UTF-8 写入根目录内文本文件（相对路径）。 */
  writeWorkspaceFile?: (path: string, text: string) => Promise<void>;
  /** 写入二进制文件（仅图片，base64；用于粘贴截图落盘）。 */
  writeWorkspaceBytes?: (path: string, dataBase64: string) => Promise<void>;
  /** 新建目录或空 md 文档。 */
  createWorkspaceEntry?: (request: WorkspaceCreateRequest) => Promise<void>;
  /** 删除文件或目录（目录递归）。 */
  deleteWorkspaceEntry?: (path: string) => Promise<void>;
  /** 订阅根目录内变更推送（watcher 防抖合并）；返回取消订阅函数。 */
  onWorkspaceChanged?: (listener: (change: WorkspaceChangeSet) => void) => () => void;
  // ---- 云端账号（登录解锁会员）；浏览器预览/测试环境可未实现，调用方需判空。----
  /** 在系统浏览器打开站点授权页；登录结果经 `onAuthStatus` 推送，本调用不等待。 */
  loginAccount?: () => Promise<AuthLoginResult>;
  /** 退出登录并清除本地凭据；返回登出后的状态。 */
  logoutAccount?: () => Promise<AuthStatus>;
  /** 查询当前账号与会员状态（不含 token）；access token 有效时直接返回缓存。 */
  getAuthStatus?: () => Promise<AuthStatus>;
  /** 强制从云端同步账号与额度快照（打开账户面板时调用）。 */
  syncAuthStatus?: () => Promise<AuthStatus>;
  /** 订阅账号状态变化；返回取消订阅函数。 */
  onAuthStatus?: (listener: (status: AuthStatus) => void) => () => void;
  /** 读取当前账号可见的站点公告；未登录返回空列表。 */
  getAnnouncements?: () => Promise<DesktopAnnouncement[]>;
  /** 标记当前账号可见公告为已读。 */
  markAnnouncementRead?: (id: number) => Promise<void>;
  // ---- 应用更新（版本号、手动检查、立即安装）；浏览器预览/测试环境可未实现，调用方需判空。----
  /** 读取当前更新状态；包含当前版本号，设置页据此展示。 */
  getUpdateStatus?: () => Promise<UpdateStatus>;
  /** 手动检查更新；发现新版本后等待用户点击下载。 */
  checkForUpdates?: () => Promise<UpdateStatus>;
  /** 点击后的下载（也用于失败重试）；带进度推送。 */
  downloadUpdate?: () => Promise<UpdateStatus>;
  /** 立即重启并安装已下载的更新；失败时 started=false，应用仍运行。 */
  installUpdateNow?: () => Promise<UpdateInstallResult>;
  /** 订阅更新状态变化；返回取消订阅函数。 */
  onUpdateStatus?: (listener: (status: UpdateStatus) => void) => () => void;
}

/** `computer-guide` renderer's least-privilege preload surface. */
export interface ComputerGuideBridge {
  onSceneChanged(listener: (scene: ComputerGuideState | null) => void): () => void;
}
