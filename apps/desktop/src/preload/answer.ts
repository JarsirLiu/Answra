import {
  AmbientChannels,
  type AmbientColorPayload,
  AuthChannels,
  type AuthStatus,
  BrowserChannels,
  type BrowserChromeInsets,
  type BrowserTabId,
  type BrowserTabsState,
  type BrowserTitleBarTheme,
  type BrowserWindowState,
  CaptureChannels,
  type ContentSize,
  ConversationChannels,
  type ConversationSendCommand,
  type ConversationSnapshot,
  type DesktopBridge,
  type LiveFrame,
  type ModelCatalogRequest,
  ModelChannels,
  type ModelSettings,
  type RegionCaptureOptions,
  RemoteHostChannels,
  type RemoteHostStatus,
  type ReplyBarAction,
  type ReplyBarPlacement,
  type ReplyBarState,
  type SavedModelTarget,
  type SessionFrame,
  UpdateChannels,
  type UpdateStatus,
  WindowChannels,
  type WorkspaceChangeSet,
  WorkspaceChannels,
  type WorkspaceCreateRequest,
} from "@answra/shared";
import { contextBridge, ipcRenderer } from "electron";

/** Answer profile preload API. 浏览器是随主进程常驻的能力，各 preload 入口都必须暴露它的 API，
    否则浏览器窗口收不到 tabs/state，页签与地址栏会整体失效。 */
const bridge: DesktopBridge = {
  fitContent: (size: ContentSize) => ipcRenderer.send(WindowChannels.FitContent, size),
  close: () => ipcRenderer.send(WindowChannels.Close),
  setReplyBarState: (state: ReplyBarState | null) =>
    ipcRenderer.send(WindowChannels.SetReplyBarState, state),
  fitReplyBar: (size: ContentSize) => ipcRenderer.send(WindowChannels.FitReplyBar, size),
  onReplyBarPlacement: (listener: (placement: ReplyBarPlacement) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, placement: ReplyBarPlacement) =>
      listener(placement);
    ipcRenderer.on(WindowChannels.ReplyBarPlacement, wrapped);
    return () => ipcRenderer.removeListener(WindowChannels.ReplyBarPlacement, wrapped);
  },
  sendReplyBarAction: (action: ReplyBarAction) =>
    ipcRenderer.send(WindowChannels.ReplyBarAction, action),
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
  requestReplyBarState: () => ipcRenderer.send(WindowChannels.ReplyBarReady),
  setStealth: (value: boolean) => ipcRenderer.send(WindowChannels.SetStealth, value),
  getStealthSupport: () => ipcRenderer.invoke(WindowChannels.GetStealthSupport),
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
  startRegionCapture: (options?: RegionCaptureOptions) =>
    ipcRenderer.invoke(CaptureChannels.StartRegionCapture, options),
  onAmbientColor: (listener: (payload: AmbientColorPayload) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: AmbientColorPayload) =>
      listener(payload);
    ipcRenderer.on(AmbientChannels.AmbientColor, wrapped);
    return () => ipcRenderer.removeListener(AmbientChannels.AmbientColor, wrapped);
  },
  setAmbientFollow: (value: boolean) => ipcRenderer.send(AmbientChannels.SetFollow, value),
  getConversationSnapshot: (conversationId: string) =>
    ipcRenderer.invoke(ConversationChannels.GetSnapshot, { conversationId }),
  createConversation: (conversationId: string) =>
    ipcRenderer.invoke(ConversationChannels.Create, { conversationId }),
  clearConversationMessages: (conversationId: string) =>
    ipcRenderer.invoke(ConversationChannels.ClearMessages, { conversationId }),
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
  cancelTurn: (conversationId: string, turnId: string) =>
    ipcRenderer.send(ConversationChannels.Cancel, { conversationId, turnId }),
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
  getModelSettings: () => ipcRenderer.invoke(ModelChannels.GetConfig),
  saveModelSettings: (settings: ModelSettings) =>
    ipcRenderer.invoke(ModelChannels.Configure, settings),
  activateModelSaved: (target: SavedModelTarget) =>
    ipcRenderer.invoke(ModelChannels.ActivateSaved, target),
  revealModelApiKey: () => ipcRenderer.invoke(ModelChannels.GetApiKey),
  listModelIds: (request: ModelCatalogRequest) =>
    ipcRenderer.invoke(ModelChannels.ListModels, request),
  clearModelSettings: () => ipcRenderer.invoke(ModelChannels.ClearConfig),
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
