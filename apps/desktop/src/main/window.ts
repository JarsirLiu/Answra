import { join } from "node:path";
import {
  type AgentConnectionState,
  AuthChannels,
  type AuthStatus,
  type BrowserChromeInsets,
  type BrowserExecuteCommand,
  type BrowserExecuteResult,
  type BrowserTabId,
  type BrowserTitleBarTheme,
  ConnectionChannels,
  type ContentSize,
  ConversationChannels,
  type ConversationSnapshot,
  type LiveFrame,
  type PetAction,
  type PetActorReport,
  PetChannels,
  type PetLayout,
  type PetReleaseRequest,
  type PetSceneIntent,
  type PetSettings,
  type PetSpeechDraft,
  type RegionSelection,
  RemoteHostChannels,
  type RemoteHostStatus,
  type ReplyBarAction,
  type ReplyBarState,
  type SessionFrame,
  SurfaceChannels,
  type SurfacePresetId,
  type TtsAudioFrame,
  TtsChannels,
  type TtsFailureEvent,
  type TtsStopPayload,
  WindowChannels,
} from "@answra/shared";
import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";
import { app, type BrowserWindow } from "electron";
import { createBrowserWindowController } from "./browser/window/browserWindowController";
import { createMainWindowController } from "./mainWindowController";
import { createPetService } from "./pet/petService";
import { createReplyBarWindowController } from "./replyBarWindowController";
import { createSurfaceService } from "./surface/surfaceService";
import { createSurfaceStateStore } from "./surface/surfaceStateStore";
import { getWindowCaptureDiagnostics } from "./windowCaptureProtection";
import { createWindowStealthController } from "./windowStealthController";
import { createWindowSurfaceRegistry, type WindowSurfaceDescriptor } from "./windowSurfaceRegistry";

let windowController: ReturnType<typeof createMainWindowController>;
let stealthController: ReturnType<typeof createWindowStealthController>;
let replyBarController: ReturnType<typeof createReplyBarWindowController>;
let browserController: ReturnType<typeof createBrowserWindowController>;
let surfaceService: ReturnType<typeof createSurfaceService>;
let petService: ReturnType<typeof createPetService>;
const windowSurfaceRegistry = createWindowSurfaceRegistry();
const surfaceStateStore = createSurfaceStateStore(() =>
  join(app.getPath("appData"), "Answra", "surfaces", "state.json"),
);

export function registerWindowSurface(
  window: BrowserWindow,
  descriptor: WindowSurfaceDescriptor,
): () => void {
  return windowSurfaceRegistry.register(window, descriptor);
}

export function prepareWindowToShow(window: BrowserWindow): boolean {
  return windowSurfaceRegistry.prepareToShow(window);
}

export function prepareWindowCaptureProtection(window: BrowserWindow): boolean {
  return windowSurfaceRegistry.prepareCaptureProtection(window);
}

function ensureControllers(): void {
  if (windowController) return;
  windowController = createMainWindowController({
    registerWindowSurface,
    prepareWindowToShow,
    onClosed: () => {
      replyBarController?.close();
      surfaceService?.dismiss();
      petService?.controller.close();
    },
  });
  replyBarController = createReplyBarWindowController({
    getMainWindow: () => windowController.getWindow(),
    registerWindowSurface,
    prepareWindowToShow,
    logCaptureSurfaceState,
    sendReplyBarAction,
  });
  browserController = createBrowserWindowController({
    registerWindowSurface,
    prepareWindowToShow,
    isStealthEnabled,
  });
  stealthController = createWindowStealthController({
    getMainWindow: () => windowController.getWindow(),
    applyWindowPolicies: (enabled) => windowSurfaceRegistry.setStealthEnabled(enabled),
    refreshWindowPolicies: (reason) => windowSurfaceRegistry.refresh(reason),
  });
  surfaceService = createSurfaceService({
    registerWindowSurface,
    prepareWindowToShow,
    isStealthEnabled: () => stealthController.isEnabled(),
    readPosition: () => surfaceStateStore.readPosition(),
    writePosition: (position) => surfaceStateStore.writePosition(position),
    forwardAction: (event) => {
      const mainWindow = windowController.getWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(SurfaceChannels.ActionForwarded, event);
      }
    },
  });
  petService = createPetService({
    registerWindowSurface,
    prepareWindowToShow,
    statePath: () => join(app.getPath("appData"), "Answra", "pet", "state.json"),
    forwardAction: (action) => {
      const mainWindow = windowController.getWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(PetChannels.ActionForwarded, action);
      }
    },
  });
  petService.subscribeSettings((settings) => {
    const mainWindow = windowController.getWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(PetChannels.SettingsChanged, settings);
    }
  });
}

export function clampToWorkArea(size: ContentSize): ContentSize {
  ensureControllers();
  return windowController.clampToWorkArea(size);
}
export function resizeWindowToContent(size: ContentSize): void {
  ensureControllers();
  windowController.resizeToContent(size);
}
export function getWindow(): BrowserWindow | undefined {
  ensureControllers();
  return windowController.getWindow();
}
export function getReplyBarWindow(): BrowserWindow | undefined {
  ensureControllers();
  return replyBarController.getWindow();
}
export function sendConversationSnapshot(snapshot: ConversationSnapshot): void {
  const mainWindow = getWindow();
  if (mainWindow && !mainWindow.isDestroyed())
    mainWindow.webContents.send(ConversationChannels.SnapshotChanged, snapshot);
  const replyWindow = getReplyBarWindow();
  if (
    snapshot.conversationId === replyBarController.getConversationId() &&
    replyWindow &&
    !replyWindow.isDestroyed()
  )
    replyWindow.webContents.send(ConversationChannels.SnapshotChanged, snapshot);
}

/** durable 事实帧只发给关心该会话的窗口；迁移期与旧事件通道并行。 */
export function sendSessionFrame(frame: SessionFrame): void {
  const mainWindow = getWindow();
  if (mainWindow && !mainWindow.isDestroyed())
    mainWindow.webContents.send(ConversationChannels.SessionFrame, frame);
  const replyWindow = getReplyBarWindow();
  if (
    frame.sessionId === replyBarController.getConversationId() &&
    replyWindow &&
    !replyWindow.isDestroyed()
  )
    replyWindow.webContents.send(ConversationChannels.SessionFrame, frame);
}

/** live 增量帧不参与重放，窗口不在也不补发。 */
export function sendLiveFrame(frame: LiveFrame): void {
  const mainWindow = getWindow();
  if (mainWindow && !mainWindow.isDestroyed())
    mainWindow.webContents.send(ConversationChannels.LiveFrame, frame);
  const replyWindow = getReplyBarWindow();
  if (
    frame.sessionId === replyBarController.getConversationId() &&
    replyWindow &&
    !replyWindow.isDestroyed()
  )
    replyWindow.webContents.send(ConversationChannels.LiveFrame, frame);
}

/** 把 Agent 连接状态推给所有还活着的窗口（主窗口与独立回复窗口共用一份事实）。 */
export function sendConnectionState(state: AgentConnectionState): void {
  for (const target of [getWindow(), getReplyBarWindow()]) {
    if (target && !target.isDestroyed())
      target.webContents.send(ConnectionChannels.StateChanged, state);
  }
}
/** 把账号状态推给所有还活着的窗口（主悬浮条与独立回复窗口都要能刷门禁）。 */
export function sendAuthStatus(status: AuthStatus): void {
  for (const target of [getWindow(), getReplyBarWindow()]) {
    if (target && !target.isDestroyed()) target.webContents.send(AuthChannels.Status, status);
  }
}
export function sendRemoteHostStatus(status: RemoteHostStatus): void {
  const mainWindow = getWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(RemoteHostChannels.Status, status);
  }
}
/** TTS 音频只发给主窗口：演练面板只存在于主悬浮条。 */
export function sendTtsAudio(frame: TtsAudioFrame): void {
  const mainWindow = getWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(TtsChannels.Audio, frame);
  }
}
export function sendTtsStopped(payload: TtsStopPayload): void {
  const mainWindow = getWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(TtsChannels.Stopped, payload);
  }
}
export function sendTtsFailed(event: TtsFailureEvent): void {
  const mainWindow = getWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(TtsChannels.Failed, event);
  }
}
export function isStealthEnabled(): boolean {
  ensureControllers();
  return stealthController.isEnabled();
}
export { positionWindowNearSelection } from "./windowLayout";
export function setReplyBarAnchor(selection: RegionSelection): void {
  ensureControllers();
  replyBarController.setAnchor(selection);
}
/**
 * 迁移期单点开关：独立回复窗口入口已关闭。
 * 主窗口已统一改为内联 ReplySlot（useReplyWorkflow inline=true），此开关为防回退兜底：
 * 即使有调用方误推非空状态也不会创建/激活独立窗口，只放行 null 以清理残留。
 * 待内联形态实机验证通过后，连同 replyBarController 与 ReplyBarWindowApp 一并移除。
 */
const DETACHED_REPLY_WINDOW_ENABLED: boolean = false;

export function setReplyBarWindowState(state: ReplyBarState | null): void {
  ensureControllers();
  if (state !== null && !DETACHED_REPLY_WINDOW_ENABLED) return;
  replyBarController.setState(state);
}
export function isReplyBarWindowFromSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  ensureControllers();
  return replyBarController.isFromSender(event);
}
export function isReplyBarConversationId(conversationId: string): boolean {
  ensureControllers();
  return replyBarController.getConversationId() === conversationId;
}
export function hideReplyBarWindowForCapture(): boolean {
  ensureControllers();
  return replyBarController.hideForCapture();
}
export function restoreReplyBarWindowAfterCapture(wasVisible: boolean): void {
  ensureControllers();
  replyBarController.restoreAfterCapture(wasVisible);
}
export function resizeReplyBarWindow(size: ContentSize): void {
  ensureControllers();
  replyBarController.resize(size);
}
export function sendReplyBarAction(action: ReplyBarAction): void {
  const window = getWindow();
  if (window && !window.isDestroyed())
    window.webContents.send(WindowChannels.ReplyBarAction, action);
}
export function sendReplyBarState(): void {
  ensureControllers();
  replyBarController.sendState();
}
/** 产品代码按内置预设显示浮窗；返回是否通过校验并交给窗口宿主。 */
export function showSurface(presetId: SurfacePresetId): { shown: boolean } {
  ensureControllers();
  return surfaceService.showPreset(presetId);
}
export function isSurfaceWindowFromSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  ensureControllers();
  return surfaceService.isFromSender(event);
}
export function sendSurfaceState(): void {
  ensureControllers();
  surfaceService.sendState();
}
export function dismissSurface(): void {
  ensureControllers();
  surfaceService.dismiss();
}
export function handleSurfaceAction(actionId: string): void {
  ensureControllers();
  surfaceService.handleAction(actionId);
}
export function resizeSurfaceWindow(size: ContentSize): void {
  ensureControllers();
  surfaceService.resize(size);
}
export function getPetSettings(): PetSettings {
  ensureControllers();
  return petService.getSettings();
}
export function setPetEnabled(enabled: boolean): PetSettings {
  ensureControllers();
  return petService.setEnabled(enabled);
}
export function reportPetActor(report: PetActorReport): void {
  ensureControllers();
  petService.report(report);
}
export function releasePetActor(request: PetReleaseRequest): void {
  ensureControllers();
  petService.release(request);
}
export function setPetSceneIntent(intent: PetSceneIntent): void {
  ensureControllers();
  petService.setSceneIntent(intent);
}
export function relayPetSpeech(draft: PetSpeechDraft): void {
  ensureControllers();
  petService.speak(draft);
}
export function setPetLayout(layout: PetLayout): void {
  ensureControllers();
  petService.setLayout(layout);
}
export function isPetWindowFromSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  ensureControllers();
  return petService.controller.isFromSender(event);
}
export function isPetOverlayFromSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  ensureControllers();
  return petService.overlay.isFromSender(event);
}
/** pet renderer 就绪：必须调用 handleReady 才会打开状态推送并显示窗口。 */
export function handlePetReady(): void {
  ensureControllers();
  petService.controller.handleReady();
}
/** pet-overlay 浮层请求收起（Esc）：状态由 main 收口。 */
export function dismissPetOverlay(): void {
  ensureControllers();
  petService.dismissOverlay();
}
/** pet-overlay 浮层就绪：开始接收气泡/入口视图。 */
export function handlePetOverlayReady(): void {
  ensureControllers();
  petService.overlay.handleReady();
}
export function handlePetAction(action: PetAction): void {
  ensureControllers();
  petService.handleAction(action);
}
/** 托盘等主进程入口把动作转给主窗口，与 pet 窗口动作走同一条渲染层通道。 */
export function forwardPetAction(action: PetAction): void {
  ensureControllers();
  const mainWindow = windowController.getWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(PetChannels.ActionForwarded, action);
  }
}
export function setPetPassthrough(ignore: boolean): void {
  ensureControllers();
  petService.controller.setIgnoreMouseEvents(ignore);
}
export function setPetDragging(active: boolean): void {
  ensureControllers();
  petService.setDragging(active);
}
export function hidePetWindowForCapture(): boolean {
  ensureControllers();
  return petService.controller.hideForCapture();
}
export function restorePetWindowAfterCapture(wasVisible: boolean): void {
  ensureControllers();
  petService.controller.restoreAfterCapture(wasVisible);
}
export function onPetSettingsChanged(listener: (settings: PetSettings) => void): () => void {
  ensureControllers();
  return petService.subscribeSettings(listener);
}
export function openBrowserWindow(): { opened: boolean } {
  ensureControllers();
  return { opened: browserController.open() };
}
export function closeBrowserWindow(): void {
  ensureControllers();
  browserController.close();
}
export function navigateBrowser(url: string): void {
  ensureControllers();
  browserController.navigate(url);
}
/** 浏览器工具的平台原语入口：语义与校验都在 agent 进程，这里只转发执行。 */
export function executeBrowserCommand(
  command: BrowserExecuteCommand,
): Promise<BrowserExecuteResult> {
  ensureControllers();
  return browserController.execute(command);
}
export function browserBack(): void {
  ensureControllers();
  browserController.goBack();
}
export function browserForward(): void {
  ensureControllers();
  browserController.goForward();
}
export function browserReload(): void {
  ensureControllers();
  browserController.reload();
}
export function toggleBrowserFullscreen(): { blocked: boolean } {
  ensureControllers();
  return browserController.toggleFullScreen();
}
export function openBrowserTab(url?: string): boolean {
  ensureControllers();
  return browserController.newTab(url);
}
export function closeBrowserTab(tabId: BrowserTabId): boolean {
  ensureControllers();
  return browserController.closeTab(tabId);
}
export function selectBrowserTab(tabId: BrowserTabId): boolean {
  ensureControllers();
  return browserController.selectTab(tabId);
}
export function moveBrowserTab(tabId: BrowserTabId, toIndex: number): boolean {
  ensureControllers();
  return browserController.moveTab(tabId, toIndex);
}
export function showBrowserTabMenu(tabId: BrowserTabId): void {
  ensureControllers();
  browserController.showTabMenu(tabId);
}

export function setBrowserChromeInsets(insets: BrowserChromeInsets): void {
  ensureControllers();
  browserController.setChromeInsets(insets);
}

export function setBrowserTitleBarTheme(theme: BrowserTitleBarTheme): void {
  ensureControllers();
  browserController.setTitleBarTheme(theme);
}
export function sendBrowserState(): void {
  ensureControllers();
  browserController.sendState();
}
/** 浏览器 renderer 就绪：必须调用 handleReady 才会打开 state/tabs 推送通道。 */
export function handleBrowserReady(): void {
  ensureControllers();
  browserController.handleReady();
}
export function isBrowserWindowFromSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  ensureControllers();
  return browserController.isFromSender(event);
}
export function isWindowFromSender(
  window: BrowserWindow | undefined,
  event: IpcMainEvent | IpcMainInvokeEvent,
): boolean {
  return event.sender === window?.webContents;
}
export function applyStealth(value: boolean): void {
  ensureControllers();
  stealthController.apply(value);
  surfaceService.sendState();
}
export function refreshStealthCaptureProtection(reason = "window-restore"): void {
  ensureControllers();
  stealthController.refresh(reason);
}
export function isStealthSupported(): boolean {
  ensureControllers();
  return stealthController.isSupported();
}
function logCaptureSurfaceState(reason: string, window: BrowserWindow): void {
  console.info("[window][capture-protection] surface lifecycle", {
    reason,
    ...getWindowCaptureDiagnostics(window),
  });
}
export function createMainWindow(): BrowserWindow {
  ensureControllers();
  const window = windowController.create();
  // 主窗口重建后重新拉起已启用的桌宠；窗口关闭时桌宠会一起收起。
  petService?.init();
  return window;
}
export { app };
