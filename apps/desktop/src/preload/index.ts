import {
  type AgentConnectionState,
  AmbientChannels,
  type AmbientColorPayload,
  AsrChannels,
  type AsrSettingsPatch,
  AuthChannels,
  type AuthStatus,
  BrowserChannels,
  type BrowserChromeInsets,
  type BrowserTabId,
  type BrowserTabsState,
  type BrowserTitleBarTheme,
  type BrowserWindowState,
  CaptureChannels,
  ConnectionChannels,
  type ContentSize,
  ConversationChannels,
  type ConversationImage,
  type ConversationSelection,
  type ConversationSendCommand,
  type ConversationSnapshot,
  type DesktopBridge,
  type InterviewChange,
  InterviewChannels,
  type InterviewChatRole,
  type InterviewInputSignal,
  type InterviewOnboardingPatch,
  type InterviewOnboardingState,
  type InterviewPcmFrame,
  type InterviewProjectAddRequest,
  type InterviewResumeImportRequest,
  type InterviewStageRequest,
  isInterviewAvailable,
  type LiveFrame,
  type ModelCatalogRequest,
  ModelChannels,
  type ModelSettings,
  type PetAction,
  type PetActorDelta,
  type PetActorReport,
  PetChannels,
  type PetOverlayView,
  type PetReleaseRequest,
  type PetScene,
  type PetSceneIntent,
  type PetSettings,
  type PetSpeech,
  type PetSpeechDraft,
  type RegionCaptureOptions,
  type ReleaseManifest,
  RemoteHostChannels,
  type RemoteHostStatus,
  type ReplyBarAction,
  type ReplyBarPlacement,
  type ReplyBarState,
  type SavedModelTarget,
  type SessionFrame,
  type SurfaceActionEvent,
  SurfaceChannels,
  type SurfacePresetId,
  type SurfaceWindowState,
  type TtsAudioFrame,
  TtsChannels,
  type TtsFailureEvent,
  type TtsSettingsPatch,
  type TtsSpeakRequest,
  type TtsStopPayload,
  UpdateChannels,
  type UpdateStatus,
  WindowChannels,
  type WorkspaceChangeSet,
  WorkspaceChannels,
  type WorkspaceCreateRequest,
} from "@answra/shared";
import { contextBridge, ipcRenderer } from "electron";

/**
 * 渲染进程唯一 API 面：window.answra。
 * 频道名与载荷类型来自 shared 契约，禁止在此之外新增 IPC 通道。
 */
const isPackaged = process.argv.includes("--answra-packaged=true");
const releaseManifest = JSON.parse(__ANSWRA_RELEASE_MANIFEST__) as ReleaseManifest;
const bridge: DesktopBridge = {
  isPackaged,
  // 打包态由发布清单的 interview 功能位决定；full 包自带 VAD/ASR 资源，answer 包没有该功能。
  interviewAvailable: isInterviewAvailable(isPackaged, releaseManifest.features),
  fitContent: (size: ContentSize) => {
    ipcRenderer.send(WindowChannels.FitContent, size);
  },
  close: () => {
    ipcRenderer.send(WindowChannels.Close);
  },
  setReplyBarState: (state: ReplyBarState | null) => {
    ipcRenderer.send(WindowChannels.SetReplyBarState, state);
  },
  fitReplyBar: (size: ContentSize) => {
    ipcRenderer.send(WindowChannels.FitReplyBar, size);
  },
  onReplyBarPlacement: (listener: (placement: ReplyBarPlacement) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, placement: ReplyBarPlacement) =>
      listener(placement);
    ipcRenderer.on(WindowChannels.ReplyBarPlacement, wrapped);
    return () => ipcRenderer.removeListener(WindowChannels.ReplyBarPlacement, wrapped);
  },
  sendReplyBarAction: (action: ReplyBarAction) => {
    ipcRenderer.send(WindowChannels.ReplyBarAction, action);
  },
  onReplyBarAction: (listener: (action: ReplyBarAction) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, action: ReplyBarAction) => listener(action);
    ipcRenderer.on(WindowChannels.ReplyBarAction, wrapped);
    return () => ipcRenderer.removeListener(WindowChannels.ReplyBarAction, wrapped);
  },
  onReplyBarState: (listener: (state: ReplyBarState) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, state: ReplyBarState) => listener(state);
    ipcRenderer.on(WindowChannels.ReplyBarState, wrapped);
    return () => ipcRenderer.removeListener(WindowChannels.ReplyBarState, wrapped);
  },
  requestReplyBarState: () => {
    ipcRenderer.send(WindowChannels.ReplyBarReady);
  },
  openBrowserWindow: () => ipcRenderer.invoke(BrowserChannels.Open),
  onBrowserState: (listener: (state: BrowserWindowState) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, state: BrowserWindowState) =>
      listener(state);
    ipcRenderer.on(BrowserChannels.State, wrapped);
    return () => ipcRenderer.removeListener(BrowserChannels.State, wrapped);
  },
  requestBrowserState: () => {
    ipcRenderer.send(BrowserChannels.Ready);
  },
  closeBrowserWindow: () => {
    ipcRenderer.send(BrowserChannels.Close);
  },
  navigateBrowser: (url: string) => {
    ipcRenderer.send(BrowserChannels.Navigate, { url });
  },
  browserBack: () => {
    ipcRenderer.send(BrowserChannels.Back);
  },
  browserForward: () => {
    ipcRenderer.send(BrowserChannels.Forward);
  },
  browserReload: () => {
    ipcRenderer.send(BrowserChannels.Reload);
  },
  toggleBrowserFullscreen: () => ipcRenderer.invoke(BrowserChannels.Fullscreen),
  onBrowserTabs: (listener: (state: BrowserTabsState) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, state: BrowserTabsState) => listener(state);
    ipcRenderer.on(BrowserChannels.Tabs, wrapped);
    return () => ipcRenderer.removeListener(BrowserChannels.Tabs, wrapped);
  },
  newBrowserTab: (url?: string) => {
    ipcRenderer.send(BrowserChannels.NewTab, { url });
  },
  closeBrowserTab: (tabId: BrowserTabId) => {
    ipcRenderer.send(BrowserChannels.CloseTab, { tabId });
  },
  selectBrowserTab: (tabId: BrowserTabId) => {
    ipcRenderer.send(BrowserChannels.SelectTab, { tabId });
  },
  moveBrowserTab: (tabId: BrowserTabId, toIndex: number) => {
    ipcRenderer.send(BrowserChannels.MoveTab, { tabId, toIndex });
  },
  showBrowserTabMenu: (tabId: BrowserTabId) => {
    ipcRenderer.send(BrowserChannels.ContextMenu, { tabId });
  },
  setBrowserChromeInsets: (insets: BrowserChromeInsets) => {
    ipcRenderer.send(BrowserChannels.Layout, insets);
  },
  setBrowserTitleBarTheme: (theme: BrowserTitleBarTheme) => {
    ipcRenderer.send(BrowserChannels.TitleBarTheme, theme);
  },
  showSurface: (presetId: SurfacePresetId) =>
    ipcRenderer.invoke(SurfaceChannels.Show, { presetId }),
  onSurfaceState: (listener: (state: SurfaceWindowState) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, state: SurfaceWindowState) =>
      listener(state);
    ipcRenderer.on(SurfaceChannels.State, wrapped);
    return () => ipcRenderer.removeListener(SurfaceChannels.State, wrapped);
  },
  requestSurfaceState: () => {
    ipcRenderer.send(SurfaceChannels.Ready);
  },
  dismissSurface: () => {
    ipcRenderer.send(SurfaceChannels.Dismiss);
  },
  sendSurfaceAction: (actionId: string) => {
    ipcRenderer.send(SurfaceChannels.Action, { actionId });
  },
  fitSurface: (size: ContentSize) => {
    ipcRenderer.send(SurfaceChannels.Fit, size);
  },
  onSurfaceAction: (listener: (event: SurfaceActionEvent) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, event: SurfaceActionEvent) =>
      listener(event);
    ipcRenderer.on(SurfaceChannels.ActionForwarded, wrapped);
    return () => ipcRenderer.removeListener(SurfaceChannels.ActionForwarded, wrapped);
  },
  reportPetActor: (report: PetActorReport) => {
    ipcRenderer.send(PetChannels.Report, report);
  },
  releasePetActor: (request: PetReleaseRequest) => {
    ipcRenderer.send(PetChannels.Release, request);
  },
  setPetSceneIntent: (intent: PetSceneIntent) => {
    ipcRenderer.send(PetChannels.SceneIntent, intent);
  },
  sendPetSpeech: (draft: PetSpeechDraft) => {
    ipcRenderer.send(PetChannels.Speak, draft);
  },
  getPetSettings: () => ipcRenderer.invoke(PetChannels.GetSettings),
  setPetEnabled: (enabled: boolean) => ipcRenderer.invoke(PetChannels.SetEnabled, { enabled }),
  onPetSettings: (listener: (settings: PetSettings) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, settings: PetSettings) =>
      listener(settings);
    ipcRenderer.on(PetChannels.SettingsChanged, wrapped);
    return () => ipcRenderer.removeListener(PetChannels.SettingsChanged, wrapped);
  },
  onPetScene: (listener: (scene: PetScene) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, scene: PetScene) => listener(scene);
    ipcRenderer.on(PetChannels.Scene, wrapped);
    return () => ipcRenderer.removeListener(PetChannels.Scene, wrapped);
  },
  onPetActor: (listener: (delta: PetActorDelta) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, delta: PetActorDelta) => listener(delta);
    ipcRenderer.on(PetChannels.Actor, wrapped);
    return () => ipcRenderer.removeListener(PetChannels.Actor, wrapped);
  },
  onPetSpeech: (listener: (speech: PetSpeech) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, speech: PetSpeech) => listener(speech);
    ipcRenderer.on(PetChannels.Speech, wrapped);
    return () => ipcRenderer.removeListener(PetChannels.Speech, wrapped);
  },
  requestPetState: () => {
    ipcRenderer.send(PetChannels.Ready);
  },
  sendPetAction: (action: PetAction) => {
    ipcRenderer.send(PetChannels.Action, action);
  },
  onPetAction: (listener: (action: PetAction) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, action: PetAction) => listener(action);
    ipcRenderer.on(PetChannels.ActionForwarded, wrapped);
    return () => ipcRenderer.removeListener(PetChannels.ActionForwarded, wrapped);
  },
  setPetPassthrough: (ignore: boolean) => {
    ipcRenderer.send(PetChannels.SetPassthrough, { ignore });
  },
  setPetDragging: (active: boolean) => {
    ipcRenderer.send(PetChannels.Drag, { active });
  },
  requestPetOverlayState: () => {
    ipcRenderer.send(PetChannels.OverlayReady);
  },
  onPetOverlayView: (listener: (view: PetOverlayView) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, view: PetOverlayView) => listener(view);
    ipcRenderer.on(PetChannels.OverlayView, wrapped);
    return () => ipcRenderer.removeListener(PetChannels.OverlayView, wrapped);
  },
  sendPetOverlayAction: (action: PetAction) => {
    ipcRenderer.send(PetChannels.OverlayAction, action);
  },
  dismissPetOverlay: () => {
    ipcRenderer.send(PetChannels.OverlayDismiss);
  },
  setStealth: (value: boolean) => {
    ipcRenderer.send(WindowChannels.SetStealth, value);
  },
  getStealthSupport: () => ipcRenderer.invoke(WindowChannels.GetStealthSupport),
  openExternal: (url: string) => ipcRenderer.invoke(WindowChannels.OpenExternal, url),
  startRegionCapture: (options?: RegionCaptureOptions) =>
    ipcRenderer.invoke(CaptureChannels.StartRegionCapture, options),
  onAmbientColor: (listener: (payload: AmbientColorPayload) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: AmbientColorPayload) => {
      listener(payload);
    };
    ipcRenderer.on(AmbientChannels.AmbientColor, wrapped);
    return () => {
      ipcRenderer.removeListener(AmbientChannels.AmbientColor, wrapped);
    };
  },
  setAmbientFollow: (value: boolean) => {
    ipcRenderer.send(AmbientChannels.SetFollow, value);
  },
  getConversationSnapshot: (conversationId: string) =>
    ipcRenderer.invoke(ConversationChannels.GetSnapshot, { conversationId }),
  listBots: () => ipcRenderer.invoke(ConversationChannels.ListBots),
  listConversationSessions: (query) => ipcRenderer.invoke(ConversationChannels.ListSessions, query),
  deleteConversationSession: (conversationId: string) =>
    ipcRenderer.invoke(ConversationChannels.DeleteSession, { conversationId }),
  createConversation: (conversationId: string, selection?: ConversationSelection) =>
    ipcRenderer.invoke(ConversationChannels.Create, { conversationId, selection }),
  clearConversationMessages: (conversationId: string) =>
    ipcRenderer.invoke(ConversationChannels.ClearMessages, { conversationId }),
  compactConversation: (conversationId: string, instructions?: string) =>
    ipcRenderer.invoke(ConversationChannels.Compact, { conversationId, instructions }),
  readSessionFrames: (conversationId: string, afterSeq: number) =>
    ipcRenderer.invoke(ConversationChannels.ReadFrames, { conversationId, afterSeq }),
  sendConversationMessage: (command: ConversationSendCommand) =>
    ipcRenderer.invoke(ConversationChannels.Send, command),
  waitForConversationQueue: (conversationId: string, queueId: string) =>
    ipcRenderer.invoke(ConversationChannels.WaitQueue, { conversationId, queueId }),
  getConversationQueuePosition: (conversationId: string, queueId: string) =>
    ipcRenderer.invoke(ConversationChannels.QueuePosition, { conversationId, queueId }),
  appendConversationUserMessage: (conversationId: string, text: string) =>
    ipcRenderer.invoke(ConversationChannels.AppendUserMessage, { conversationId, text }),
  cancelTurn: (conversationId: string, turnId: string, role?: InterviewChatRole) =>
    ipcRenderer.send(ConversationChannels.Cancel, { conversationId, turnId, role }),
  onConversationSnapshot: (listener: (snapshot: ConversationSnapshot) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, snapshot: ConversationSnapshot) =>
      listener(snapshot);
    ipcRenderer.on(ConversationChannels.SnapshotChanged, wrapped);
    return () => ipcRenderer.removeListener(ConversationChannels.SnapshotChanged, wrapped);
  },
  onSessionFrame: (listener: (frame: SessionFrame) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, frame: SessionFrame) => listener(frame);
    ipcRenderer.on(ConversationChannels.SessionFrame, wrapped);
    return () => ipcRenderer.removeListener(ConversationChannels.SessionFrame, wrapped);
  },
  onLiveFrame: (listener: (frame: LiveFrame) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, frame: LiveFrame) => listener(frame);
    ipcRenderer.on(ConversationChannels.LiveFrame, wrapped);
    return () => ipcRenderer.removeListener(ConversationChannels.LiveFrame, wrapped);
  },
  getRemoteHostStatus: () => ipcRenderer.invoke(RemoteHostChannels.GetStatus),
  connectRemoteHost: () => ipcRenderer.invoke(RemoteHostChannels.Connect),
  disconnectRemoteHost: () => ipcRenderer.invoke(RemoteHostChannels.Disconnect),
  onRemoteHostStatus: (listener: (status: RemoteHostStatus) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, status: RemoteHostStatus) =>
      listener(status);
    ipcRenderer.on(RemoteHostChannels.Status, wrapped);
    return () => ipcRenderer.removeListener(RemoteHostChannels.Status, wrapped);
  },
  getConnectionState: () => ipcRenderer.invoke(ConnectionChannels.GetState),
  onConnectionState: (listener: (state: AgentConnectionState) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, state: AgentConnectionState) =>
      listener(state);
    ipcRenderer.on(ConnectionChannels.StateChanged, wrapped);
    return () => ipcRenderer.removeListener(ConnectionChannels.StateChanged, wrapped);
  },
  getModelSettings: () => ipcRenderer.invoke(ModelChannels.GetConfig),
  saveModelSettings: (settings: ModelSettings) =>
    ipcRenderer.invoke(ModelChannels.Configure, settings),
  activateModelSaved: (target: SavedModelTarget) =>
    ipcRenderer.invoke(ModelChannels.ActivateSaved, target),
  revealModelApiKey: () => ipcRenderer.invoke(ModelChannels.GetApiKey),
  listModelIds: (request: ModelCatalogRequest) =>
    ipcRenderer.invoke(ModelChannels.ListModels, request),
  clearModelSettings: () => ipcRenderer.invoke(ModelChannels.ClearConfig),
  startInterview: (conversationId: string, role?: InterviewChatRole) =>
    ipcRenderer.invoke(InterviewChannels.Start, { conversationId, role }),
  sendInterviewMessage: (conversationId: string, text: string) =>
    ipcRenderer.invoke(InterviewChannels.Message, { conversationId, text }),
  getInterviewRehearsalSnapshot: (conversationId?: string) =>
    ipcRenderer.invoke(
      InterviewChannels.Snapshot,
      conversationId === undefined ? undefined : { conversationId },
    ),
  openInterviewRehearsal: (conversationId?: string) =>
    ipcRenderer.invoke(
      InterviewChannels.RehearsalOpen,
      conversationId === undefined ? undefined : { conversationId },
    ),
  beginInterviewRehearsal: (conversationId: string, handoff?: string) =>
    ipcRenderer.invoke(InterviewChannels.RehearsalBegin, {
      conversationId,
      ...(handoff === undefined ? {} : { handoff }),
    }),
  openInterviewAssist: (conversationId?: string) =>
    ipcRenderer.invoke(
      InterviewChannels.AssistOpen,
      conversationId === undefined ? undefined : { conversationId },
    ),
  sendInterviewAssistMessage: (text: string, conversationId?: string) =>
    ipcRenderer.invoke(InterviewChannels.AssistMessage, { text, conversationId }),
  getInterviewAssistSnapshot: (conversationId?: string) =>
    ipcRenderer.invoke(
      InterviewChannels.AssistSnapshot,
      conversationId === undefined ? undefined : { conversationId },
    ),
  newInterviewConversation: (conversationId: string, role: InterviewChatRole) =>
    ipcRenderer.invoke(InterviewChannels.NewConversation, { conversationId, role }),
  clearInterviewConversation: (conversationId: string, role: InterviewChatRole) =>
    ipcRenderer.invoke(InterviewChannels.ClearConversation, { conversationId, role }),
  listInterviewSessions: (role: InterviewChatRole, query?: { cursor?: string; limit?: number }) =>
    ipcRenderer.invoke(InterviewChannels.ListSessions, { role, ...query }),
  deleteInterviewSession: (conversationId: string, role: InterviewChatRole) =>
    ipcRenderer.invoke(InterviewChannels.DeleteSession, { conversationId, role }),
  openInterviewIntake: () => ipcRenderer.invoke(InterviewChannels.IntakeOpen),
  sendInterviewIntakeMessage: (text: string, images: ConversationImage[]) =>
    ipcRenderer.invoke(InterviewChannels.IntakeMessage, { text, images }),
  getInterviewIntakeSnapshot: () => ipcRenderer.invoke(InterviewChannels.IntakeSnapshot),
  stopInterview: (sessionId: string) => ipcRenderer.invoke(InterviewChannels.Stop, { sessionId }),
  markInterviewCaptureReady: (sessionId: string) =>
    ipcRenderer.invoke(InterviewChannels.CaptureReady, { sessionId }),
  failInterviewCapture: (sessionId: string) =>
    ipcRenderer.invoke(InterviewChannels.CaptureFailed, { sessionId }),
  sendInterviewPcmFrame: (frame: InterviewPcmFrame) => {
    ipcRenderer.send(InterviewChannels.AudioFrame, frame);
  },
  reportInterviewInputSignal: (signal: InterviewInputSignal) => {
    ipcRenderer.send(InterviewChannels.InputSignal, signal);
  },
  onInterviewAudioCredit: (listener: (credit: { sessionId: string; count: number }) => void) => {
    const wrapped = (
      _event: Electron.IpcRendererEvent,
      credit: { sessionId: string; count: number },
    ) => listener(credit);
    ipcRenderer.on(InterviewChannels.AudioCredit, wrapped);
    return () => ipcRenderer.removeListener(InterviewChannels.AudioCredit, wrapped);
  },
  onInterviewChange: (listener: (change: InterviewChange) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, change: InterviewChange) =>
      listener(change);
    ipcRenderer.on(InterviewChannels.Change, wrapped);
    return () => ipcRenderer.removeListener(InterviewChannels.Change, wrapped);
  },
  getAsrSettings: () => ipcRenderer.invoke(AsrChannels.GetSettings),
  saveAsrSettings: (patch: AsrSettingsPatch) => ipcRenderer.invoke(AsrChannels.SaveSettings, patch),
  revealAsrApiKey: (providerId: string) =>
    ipcRenderer.invoke(AsrChannels.RevealApiKey, { providerId }),
  getTtsSettings: () => ipcRenderer.invoke(TtsChannels.GetSettings),
  saveTtsSettings: (patch: TtsSettingsPatch) => ipcRenderer.invoke(TtsChannels.SaveSettings, patch),
  revealTtsApiKey: (providerId: string) =>
    ipcRenderer.invoke(TtsChannels.RevealApiKey, { providerId }),
  speakTts: (request: TtsSpeakRequest) => ipcRenderer.invoke(TtsChannels.Speak, request),
  stopTts: (payload: TtsStopPayload) => {
    void ipcRenderer.invoke(TtsChannels.Stop, payload).catch((error: unknown) => {
      console.warn("[tts] 停止请求失败", error);
    });
  },
  onTtsAudio: (listener: (frame: TtsAudioFrame) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, frame: TtsAudioFrame) => listener(frame);
    ipcRenderer.on(TtsChannels.Audio, wrapped);
    return () => ipcRenderer.removeListener(TtsChannels.Audio, wrapped);
  },
  onTtsStopped: (listener: (payload: TtsStopPayload) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: TtsStopPayload) =>
      listener(payload);
    ipcRenderer.on(TtsChannels.Stopped, wrapped);
    return () => ipcRenderer.removeListener(TtsChannels.Stopped, wrapped);
  },
  onTtsFailed: (listener: (event: TtsFailureEvent) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, event: TtsFailureEvent) => listener(event);
    ipcRenderer.on(TtsChannels.Failed, wrapped);
    return () => ipcRenderer.removeListener(TtsChannels.Failed, wrapped);
  },
  getInterviewOnboardingState: () => ipcRenderer.invoke(InterviewChannels.OnboardingGetState),
  pickInterviewResume: () => ipcRenderer.invoke(InterviewChannels.OnboardingPickResume),
  importInterviewResume: (request: InterviewResumeImportRequest) =>
    ipcRenderer.invoke(InterviewChannels.OnboardingImportResume, request),
  updateInterviewOnboarding: (patch: InterviewOnboardingPatch) =>
    ipcRenderer.invoke(InterviewChannels.OnboardingUpdate, patch),
  addInterviewOnboardingProject: (request: InterviewProjectAddRequest) =>
    ipcRenderer.invoke(InterviewChannels.OnboardingAddProject, request),
  completeInterviewOnboarding: () => ipcRenderer.invoke(InterviewChannels.OnboardingComplete),
  skipInterviewOnboarding: () => ipcRenderer.invoke(InterviewChannels.OnboardingSkip),
  reopenInterviewOnboarding: () => ipcRenderer.invoke(InterviewChannels.OnboardingReopen),
  startInterviewRehearsal: () => ipcRenderer.invoke(InterviewChannels.RehearsalStart),
  onInterviewOnboardingChanged: (listener: (state: InterviewOnboardingState) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, state: InterviewOnboardingState) =>
      listener(state);
    ipcRenderer.on(InterviewChannels.OnboardingChanged, wrapped);
    return () => ipcRenderer.removeListener(InterviewChannels.OnboardingChanged, wrapped);
  },
  onInterviewStageRequest: (listener: (request: InterviewStageRequest) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, request: InterviewStageRequest) =>
      listener(request);
    ipcRenderer.on(InterviewChannels.StageRequest, wrapped);
    return () => ipcRenderer.removeListener(InterviewChannels.StageRequest, wrapped);
  },
  getWorkspaceRoot: () => ipcRenderer.invoke(WorkspaceChannels.GetRoot),
  pickWorkspaceRoot: () => ipcRenderer.invoke(WorkspaceChannels.PickRoot),
  listWorkspaceTree: () => ipcRenderer.invoke(WorkspaceChannels.ListTree),
  readWorkspaceFile: (path: string) => ipcRenderer.invoke(WorkspaceChannels.ReadFile, { path }),
  writeWorkspaceFile: (path: string, text: string) =>
    ipcRenderer.invoke(WorkspaceChannels.WriteFile, { path, text }),
  writeWorkspaceBytes: (path: string, dataBase64: string) =>
    ipcRenderer.invoke(WorkspaceChannels.WriteBytes, { path, dataBase64 }),
  createWorkspaceEntry: (request: WorkspaceCreateRequest) =>
    ipcRenderer.invoke(WorkspaceChannels.CreateEntry, request),
  deleteWorkspaceEntry: (path: string) =>
    ipcRenderer.invoke(WorkspaceChannels.DeleteEntry, { path }),
  onWorkspaceChanged: (listener: (change: WorkspaceChangeSet) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, change: WorkspaceChangeSet) =>
      listener(change);
    ipcRenderer.on(WorkspaceChannels.Changed, wrapped);
    return () => ipcRenderer.removeListener(WorkspaceChannels.Changed, wrapped);
  },
  loginAccount: () => ipcRenderer.invoke(AuthChannels.Login),
  logoutAccount: () => ipcRenderer.invoke(AuthChannels.Logout),
  getAuthStatus: () => ipcRenderer.invoke(AuthChannels.GetStatus),
  syncAuthStatus: () => ipcRenderer.invoke(AuthChannels.Sync),
  onAuthStatus: (listener: (status: AuthStatus) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, status: AuthStatus) => listener(status);
    ipcRenderer.on(AuthChannels.Status, wrapped);
    return () => ipcRenderer.removeListener(AuthChannels.Status, wrapped);
  },
  getAnnouncements: () => ipcRenderer.invoke(AuthChannels.ListAnnouncements),
  markAnnouncementRead: (id: number) => ipcRenderer.invoke(AuthChannels.MarkAnnouncementRead, id),
  getUpdateStatus: () => ipcRenderer.invoke(UpdateChannels.GetStatus),
  checkForUpdates: () => ipcRenderer.invoke(UpdateChannels.Check),
  downloadUpdate: () => ipcRenderer.invoke(UpdateChannels.Download),
  installUpdateNow: () => ipcRenderer.invoke(UpdateChannels.InstallNow),
  onUpdateStatus: (listener: (status: UpdateStatus) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, status: UpdateStatus) => listener(status);
    ipcRenderer.on(UpdateChannels.Status, wrapped);
    return () => ipcRenderer.removeListener(UpdateChannels.Status, wrapped);
  },
};

contextBridge.exposeInMainWorld("answra", bridge);
