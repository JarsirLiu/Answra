/**
 * 独立浏览器窗口的宿主：持有 BrowserWindow、renderer 就绪与全屏等窗口事实。
 * 标签页、原生视图与页面生命周期全部委托给 `browserSession`；对 agent 只暴露 CDP
 * 平台原语（`execute`），工具语义、校验与预算仍留在 agent 进程。
 */
import path from "node:path";
import {
  BrowserChannels,
  type BrowserExecuteCommand,
  type BrowserExecuteResult,
  type BrowserTabId,
  type BrowserTabsState,
  type BrowserWindowState,
  parseBrowserUrl,
} from "@answra/shared";
import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";
import { app, BrowserWindow, screen } from "electron";
import type { WindowSurfaceDescriptor } from "../../windowSurfaceRegistry";
import { type BrowserSession, createBrowserSession } from "../session/browserSession";

const DEFAULT_WIDTH = 1_080;
const DEFAULT_HEIGHT = 720;
const MIN_WIDTH = 640;
const MIN_HEIGHT = 480;
const WORK_AREA_MARGIN = 24;

export interface BrowserWindowControllerHost {
  registerWindowSurface: (window: BrowserWindow, descriptor: WindowSurfaceDescriptor) => () => void;
  prepareWindowToShow: (window: BrowserWindow) => boolean;
  /** 隐身开启时禁止进入遮蔽式全屏；唯一来源是桌面宿主。 */
  isStealthEnabled: () => boolean;
}

export interface BrowserWindowController {
  open(): boolean;
  close(): void;
  getWindow(): BrowserWindow | undefined;
  getState(): BrowserWindowState;
  getTabsState(): BrowserTabsState | undefined;
  sendState(): void;
  handleReady(): void;
  isFromSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean;
  navigate(rawUrl: string): void;
  goBack(): void;
  goForward(): void;
  reload(): void;
  newTab(rawUrl?: string): boolean;
  closeTab(tabId: BrowserTabId): boolean;
  selectTab(tabId: BrowserTabId): boolean;
  toggleFullScreen(): { fullscreen: boolean; blocked: boolean };
  /** 浏览器工具的平台原语入口；不在这里做 Agent 工具语义。 */
  execute(command: BrowserExecuteCommand): Promise<BrowserExecuteResult>;
}

export function createBrowserWindowController(
  host: BrowserWindowControllerHost,
): BrowserWindowController {
  let windowRef: BrowserWindow | undefined;
  let session: BrowserSession | undefined;
  let rendererReady = false;
  let readyToShow = false;

  function getState(): BrowserWindowState {
    const facts = session?.getActiveFacts();
    const window = windowRef;
    return {
      url: facts?.url ?? "",
      canGoBack: facts?.canGoBack ?? false,
      canGoForward: facts?.canGoForward ?? false,
      loading: facts?.loading ?? false,
      fullscreen: window !== undefined && !window.isDestroyed() && window.isFullScreen(),
      ...(facts?.error === undefined ? {} : { error: facts.error }),
    };
  }

  function getWindow(): BrowserWindow | undefined {
    return windowRef && !windowRef.isDestroyed() ? windowRef : undefined;
  }

  function getTabsState(): BrowserTabsState | undefined {
    return session?.getTabsState();
  }

  function isFromSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    return event.sender === windowRef?.webContents;
  }

  function sendState(): void {
    if (!rendererReady) return;
    const window = getWindow();
    if (!window) return;
    window.webContents.send(BrowserChannels.State, getState());
    const tabs = getTabsState();
    if (tabs) window.webContents.send(BrowserChannels.Tabs, tabs);
  }

  function handleSessionChanged(): void {
    sendState();
  }

  function handleSessionEmpty(): void {
    close();
  }

  function handleReady(): void {
    rendererReady = true;
    if (readyToShow) showWhenReady();
  }

  function showWhenReady(): void {
    const window = getWindow();
    if (!window) return;
    session?.ensureTab();
    // 窗口就绪后再对齐一次原生 view bounds：首帧 contentBounds 可能为空，
    // 若不重算，WebContentsView 会按默认全尺寸盖住顶部 DOM chrome（页签/地址栏）。
    session?.setContentBounds(window.getContentBounds());
    sendState();
    if (host.prepareWindowToShow(window)) window.show();
  }

  function open(): boolean {
    const window = getWindow();
    if (!window) {
      createWindow();
      return true;
    }
    session?.ensureTab();
    if (!window.isVisible() && host.prepareWindowToShow(window)) window.show();
    window.focus();
    sendState();
    return true;
  }

  function close(): void {
    const window = getWindow();
    if (window?.isVisible()) window.hide();
  }

  function navigate(rawUrl: string): void {
    const url = parseBrowserUrl(rawUrl);
    if (!url) return;
    session?.navigate(url);
  }

  function goBack(): void {
    session?.goBack();
  }

  function goForward(): void {
    session?.goForward();
  }

  function reload(): void {
    session?.reload();
  }

  function newTab(rawUrl?: string): boolean {
    if (!session) return false;
    if (rawUrl === undefined) return session.newTab();
    const url = parseBrowserUrl(rawUrl);
    return url === undefined ? false : session.newTab(url);
  }

  function closeTab(tabId: BrowserTabId): boolean {
    return session?.closeTab(tabId) ?? false;
  }

  function selectTab(tabId: BrowserTabId): boolean {
    return session?.selectTab(tabId) ?? false;
  }

  async function execute(command: BrowserExecuteCommand): Promise<BrowserExecuteResult> {
    if (session === undefined && !open())
      return { ok: false, code: "browser-closed", message: "无法打开浏览器窗口" };
    if (session === undefined)
      return { ok: false, code: "browser-closed", message: "浏览器会话不可用" };
    return session.execute(command);
  }

  /** 遮蔽式全屏；隐身开启时 fail-closed 拒绝，返回 blocked 给 UI 提示。 */
  function toggleFullScreen(): { fullscreen: boolean; blocked: boolean } {
    const window = getWindow();
    if (!window) return { fullscreen: false, blocked: false };
    if (host.isStealthEnabled()) return { fullscreen: window.isFullScreen(), blocked: true };
    window.setFullScreen(!window.isFullScreen());
    return { fullscreen: window.isFullScreen(), blocked: false };
  }

  function createWindow(): void {
    const area = screen.getPrimaryDisplay().workArea;
    const width = clampDimension(DEFAULT_WIDTH, area.width, MIN_WIDTH);
    const height = clampDimension(DEFAULT_HEIGHT, area.height, MIN_HEIGHT);
    const created = new BrowserWindow({
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + (area.height - height) / 2),
      width,
      height,
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      backgroundColor: "#ffffff",
      show: false,
      webPreferences: {
        preload: path.join(__dirname, "../preload/index.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    windowRef = created;
    const descriptor: WindowSurfaceDescriptor = {
      role: "browser",
      captureProtection: "stealth-only",
      failClosed: true,
    };
    host.registerWindowSurface(created, descriptor);

    const windowSession = createBrowserSession(created, {
      onChanged: handleSessionChanged,
      onEmpty: handleSessionEmpty,
    });
    session = windowSession;
    windowSession.setContentBounds(created.getContentBounds());
    windowSession.ensureTab();

    rendererReady = false;
    readyToShow = false;
    created.on("resize", () => windowSession.setContentBounds(created.getContentBounds()));
    created.on("enter-full-screen", () => sendState());
    created.on("leave-full-screen", () => sendState());
    created.once("ready-to-show", () => {
      readyToShow = true;
      if (rendererReady) showWhenReady();
    });
    created.on("closed", () => {
      if (windowRef !== created) return;
      windowSession.dispose();
      windowRef = undefined;
      session = undefined;
      rendererReady = false;
      readyToShow = false;
    });

    if (app.isPackaged) {
      void created.loadFile(path.join(__dirname, "../../dist/index.html"), {
        query: { surface: "browser" },
      });
    } else {
      void created.loadURL("http://127.0.0.1:5180/?surface=browser");
    }
  }

  return {
    close,
    closeTab,
    getState,
    getTabsState,
    getWindow,
    goBack,
    goForward,
    handleReady,
    isFromSender,
    navigate,
    newTab,
    open,
    reload,
    selectTab,
    sendState,
    toggleFullScreen,
    execute,
  };
}

function clampDimension(requested: number, available: number, minimum: number): number {
  const limit = Math.max(1, Math.floor(available - WORK_AREA_MARGIN));
  return Math.max(minimum, Math.min(Math.round(requested), limit));
}
