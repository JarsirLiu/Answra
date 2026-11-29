/**
 * 独立浏览器窗口的宿主：只持有 BrowserWindow / WebContentsView / 导航事实，不执行 Agent 工具。
 * 与 surfaceWindowController 同形：窗口生命周期和原生 view bounds 属于同一职责，故不拆分。
 */
import path from "node:path";
import {
  BROWSER_TOOLBAR_HEIGHT,
  BrowserChannels,
  type BrowserWindowState,
  parseBrowserUrl,
} from "@answra/shared";
import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";
import { app, BrowserWindow, screen, WebContentsView } from "electron";
import type { WindowSurfaceDescriptor } from "../../windowSurfaceRegistry";

const DEFAULT_WIDTH = 1_080;
const DEFAULT_HEIGHT = 720;
const MIN_WIDTH = 640;
const MIN_HEIGHT = 480;
const WORK_AREA_MARGIN = 24;
const BROWSER_PARTITION = "persist:answra-browser";
/** Chromium 的 `did-fail-load` 用 -3 表示主动取消，不算导航失败。 */
const ERR_ABORTED = -3;

export interface BrowserWindowControllerHost {
  registerWindowSurface: (window: BrowserWindow, descriptor: WindowSurfaceDescriptor) => () => void;
  prepareWindowToShow: (window: BrowserWindow) => boolean;
  /** 隐身开启时禁止进入遮蔽式全屏；唯一来源是桌面宿主。 */
  isStealthEnabled: () => boolean;
}

const INITIAL_STATE: BrowserWindowState = {
  url: "",
  canGoBack: false,
  canGoForward: false,
  loading: false,
  fullscreen: false,
};

/** 首版只有一个标签页；用户导航、前进后退与刷新都落在这个原生 view 上。 */
export function createBrowserWindowController(host: BrowserWindowControllerHost) {
  let windowRef: BrowserWindow | undefined;
  let viewRef: WebContentsView | undefined;
  let rendererReady = false;
  let readyToShow = false;
  let state: BrowserWindowState = INITIAL_STATE;

  function getState(): BrowserWindowState {
    return state;
  }

  function getWindow(): BrowserWindow | undefined {
    return windowRef && !windowRef.isDestroyed() ? windowRef : undefined;
  }

  function isFromSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    return event.sender === windowRef?.webContents;
  }

  function sendState(): void {
    if (!rendererReady) return;
    const window = getWindow();
    if (!window) return;
    window.webContents.send(BrowserChannels.State, state);
  }

  function publish(next: BrowserWindowState): void {
    state = next;
    sendState();
  }

  function handleReady(): void {
    rendererReady = true;
    if (readyToShow) showWhenReady();
  }

  function showWhenReady(): void {
    const window = getWindow();
    if (!window) return;
    sendState();
    if (host.prepareWindowToShow(window)) window.show();
  }

  function open(): boolean {
    const window = getWindow();
    if (!window) {
      createWindow();
      return true;
    }
    if (!window.isVisible() && host.prepareWindowToShow(window)) window.show();
    window.focus();
    sendState();
    return true;
  }

  function close(): void {
    const window = getWindow();
    if (window?.isVisible()) window.hide();
  }

  function navigate(raw: string): void {
    const view = viewRef;
    if (!view || view.webContents.isDestroyed()) return;
    const url = parseBrowserUrl(raw);
    if (!url) return;
    publish({ ...state, url, loading: true, error: undefined });
    void view.webContents.loadURL(url).catch(() => markNavigationFailed());
  }

  function goBack(): void {
    const view = viewRef;
    if (!view || view.webContents.isDestroyed() || !view.webContents.canGoBack()) return;
    publish({ ...state, loading: true, error: undefined });
    view.webContents.goBack();
  }

  function goForward(): void {
    const view = viewRef;
    if (!view || view.webContents.isDestroyed() || !view.webContents.canGoForward()) return;
    publish({ ...state, loading: true, error: undefined });
    view.webContents.goForward();
  }

  function reload(): void {
    const view = viewRef;
    if (!view || view.webContents.isDestroyed()) return;
    publish({ ...state, loading: true, error: undefined });
    view.webContents.reload();
  }

  /** 遮蔽式全屏；隐身开启时 fail-closed 拒绝，返回 blocked 给 UI 提示。 */
  function toggleFullScreen(): { fullscreen: boolean; blocked: boolean } {
    const window = getWindow();
    if (!window) return { fullscreen: false, blocked: false };
    if (host.isStealthEnabled()) return { fullscreen: window.isFullScreen(), blocked: true };
    window.setFullScreen(!window.isFullScreen());
    return { fullscreen: window.isFullScreen(), blocked: false };
  }

  function markNavigationFailed(): void {
    publish({ ...state, loading: false, error: "navigation-failed" });
  }

  function syncFromView(): void {
    const view = viewRef;
    if (!view || view.webContents.isDestroyed()) return;
    publish({
      url: view.webContents.getURL(),
      canGoBack: view.webContents.canGoBack(),
      canGoForward: view.webContents.canGoForward(),
      loading: state.loading,
      error: state.error,
      fullscreen: state.fullscreen,
    });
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

    const view = new WebContentsView({
      webPreferences: {
        partition: BROWSER_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    viewRef = view;
    created.contentView.addChildView(view);
    syncViewBounds(created, view);

    const contents = view.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("did-start-loading", () => publish({ ...state, loading: true }));
    contents.on("did-finish-load", () => publish({ ...state, loading: false, error: undefined }));
    contents.on("did-fail-load", (_event, errorCode) => {
      if (errorCode === ERR_ABORTED) return;
      markNavigationFailed();
    });
    contents.on("did-navigate", syncFromView);
    contents.on("did-navigate-in-page", syncFromView);

    rendererReady = false;
    readyToShow = false;
    state = INITIAL_STATE;
    created.on("resize", () => syncViewBounds(created, view));
    created.on("enter-full-screen", () => publish({ ...state, fullscreen: true }));
    created.on("leave-full-screen", () => publish({ ...state, fullscreen: false }));
    created.once("ready-to-show", () => {
      readyToShow = true;
      if (rendererReady) showWhenReady();
    });
    created.on("closed", () => {
      if (windowRef !== created) return;
      if (!created.isDestroyed() && !view.webContents.isDestroyed())
        created.contentView.removeChildView(view);
      windowRef = undefined;
      viewRef = undefined;
      rendererReady = false;
      readyToShow = false;
      state = INITIAL_STATE;
    });

    if (app.isPackaged) {
      void created.loadFile(path.join(__dirname, "../../dist/index.html"), {
        query: { surface: "browser" },
      });
    } else {
      void created.loadURL("http://127.0.0.1:5180/?surface=browser");
    }
  }

  function syncViewBounds(window: BrowserWindow, view: WebContentsView): void {
    if (window.isDestroyed()) return;
    const bounds = window.getContentBounds();
    view.setBounds({
      x: 0,
      y: BROWSER_TOOLBAR_HEIGHT,
      width: bounds.width,
      height: Math.max(0, bounds.height - BROWSER_TOOLBAR_HEIGHT),
    });
  }

  return {
    close,
    getState,
    getWindow,
    goBack,
    goForward,
    handleReady,
    isFromSender,
    navigate,
    open,
    reload,
    sendState,
    toggleFullScreen,
  };
}

function clampDimension(requested: number, available: number, minimum: number): number {
  const limit = Math.max(1, Math.floor(available - WORK_AREA_MARGIN));
  return Math.max(minimum, Math.min(Math.round(requested), limit));
}
