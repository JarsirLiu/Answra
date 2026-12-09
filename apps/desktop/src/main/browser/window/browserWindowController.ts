/**
 * 独立浏览器窗口的宿主：持有 BrowserWindow、renderer 就绪与全屏等窗口事实。
 * 标签页、原生视图与页面生命周期全部委托给 `browserSession`；对 agent 只暴露 CDP
 * 平台原语（`execute`），工具语义、校验与预算仍留在 agent 进程。
 *
 * 窗口可见性按来源区分：用户主动打开才 show/focus；Agent 命令静默创建窗口并保持隐藏，
 * 避免每次工具调用都把浏览器弹到用户面前。用户可以从浮窗入口或快捷键把隐藏窗口调出。
 */
import path from "node:path";
import {
  BROWSER_TABSTRIP_HEIGHT,
  BrowserChannels,
  type BrowserChromeInsets,
  type BrowserExecuteCommand,
  type BrowserExecuteResult,
  type BrowserTabId,
  type BrowserTabsState,
  type BrowserTitleBarTheme,
  type BrowserWindowState,
  parseBrowserUrl,
} from "@answra/shared";
import type { IpcMainEvent, IpcMainInvokeEvent, MenuItemConstructorOptions } from "electron";
import { app, BrowserWindow, clipboard, Menu, screen } from "electron";
import type { WindowSurfaceDescriptor } from "../../windowSurfaceRegistry";
import { type BrowserSession, createBrowserSession } from "../session/browserSession";

const DEFAULT_WIDTH = 1_080;
const DEFAULT_HEIGHT = 720;
const MIN_WIDTH = 640;
const MIN_HEIGHT = 480;
const WORK_AREA_MARGIN = 24;
/** 叠层标题栏的第一帧颜色；渲染器就绪后按当前主题覆盖。 */
const DEFAULT_TITLEBAR_COLOR = "#f7f8f9";
const DEFAULT_TITLEBAR_SYMBOL_COLOR = "#343a40";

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
  /** 标签拖拽排序；纯规则在 agent，这里只应用结果。 */
  moveTab(tabId: BrowserTabId, toIndex: number): boolean;
  /** 在鼠标位置弹出原生标签菜单；页面 view 不会盖住原生菜单。 */
  showTabMenu(tabId: BrowserTabId): void;
  /** 切换遮蔽式全屏；只回报是否被隐身模式拒绝，全屏事实由窗口事件推送。 */
  toggleFullScreen(): { blocked: boolean };
  /** 渲染器测量出的 chrome 边距；原生页面据此让位。 */
  setChromeInsets(insets: BrowserChromeInsets): void;
  /** 同步原生标题栏叠层颜色；仅 Windows/Linux 生效。 */
  setTitleBarTheme(theme: BrowserTitleBarTheme): void;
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
  /** 创建来源是否要求在就绪后显示；Agent 静默创建时为 false。 */
  let showOnReady = false;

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
    if (readyToShow && showOnReady) showWhenReady();
  }

  function showWhenReady(): void {
    const window = getWindow();
    if (!window || !showOnReady) return;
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
      createWindow({ show: true });
      return true;
    }
    session?.ensureTab();
    // 隐藏窗口可能在渲染器就绪前被调出：让 ready 回调负责显示，避免先亮出空白壳。
    showOnReady = true;
    if (rendererReady && readyToShow) showWhenReady();
    if (window.isVisible()) window.focus();
    sendState();
    return true;
  }

  /** 为 Agent 命令静默准备窗口：创建后保持隐藏，用户主动打开时才显示。 */
  function createSessionSilently(): boolean {
    if (session !== undefined) return true;
    createWindow({ show: false });
    return session !== undefined;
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

  function moveTab(tabId: BrowserTabId, toIndex: number): boolean {
    return session?.moveTab(tabId, toIndex) ?? false;
  }

  /**
   * 标签右键菜单。用原生 Menu 而不是 DOM 浮层：页面是独立 WebContentsView，
   * DOM 浮层会被页面盖住。菜单默认在鼠标位置弹出，和 Chrome 一致。
   */
  function showTabMenu(tabId: BrowserTabId): void {
    const window = getWindow();
    if (!window || !session) return;
    const currentUrl = session.getTabUrl(tabId);
    // 复用统一的 URL 校验：只把真实 http(s) 地址交给剪贴板，新标签页的空地址不复制。
    const copyableUrl = currentUrl === undefined ? undefined : parseBrowserUrl(currentUrl);
    const template: MenuItemConstructorOptions[] = [
      { label: "新建标签页", click: () => newTab() },
      { label: "重新加载", click: () => session?.reloadTab(tabId) },
      { type: "separator" },
      {
        label: "复制链接",
        enabled: copyableUrl !== undefined,
        click: () => {
          if (copyableUrl !== undefined) clipboard.writeText(copyableUrl);
        },
      },
      { type: "separator" },
      { label: "关闭标签页", click: () => closeTab(tabId) },
    ];
    Menu.buildFromTemplate(template).popup({ window });
  }

  async function execute(command: BrowserExecuteCommand): Promise<BrowserExecuteResult> {
    if (!createSessionSilently())
      return { ok: false, code: "browser-closed", message: "无法创建浏览器窗口" };
    const activeSession = session;
    if (activeSession === undefined)
      return { ok: false, code: "browser-closed", message: "浏览器会话不可用" };
    return activeSession.execute(command);
  }

  /** 遮蔽式全屏；隐身开启时 fail-closed 拒绝，返回 blocked 给 UI 提示。
   *  不在这里同步读 `isFullScreen()` 回填结果：Windows 上切换是异步的，读到的可能是旧值；
   *  真正的全屏事实由 `enter/leave-full-screen` 事件经 `State` 推送。 */
  function toggleFullScreen(): { blocked: boolean } {
    const window = getWindow();
    if (!window) return { blocked: false };
    if (host.isStealthEnabled()) return { blocked: true };
    window.setFullScreen(!window.isFullScreen());
    return { blocked: false };
  }

  function setChromeInsets(insets: BrowserChromeInsets): void {
    session?.setChromeInsets(insets);
  }

  function setTitleBarTheme(theme: BrowserTitleBarTheme): void {
    const window = getWindow();
    if (!window || typeof window.setTitleBarOverlay !== "function") return;
    // 颜色合法性由 IPC 边界校验；这里信任已收窄的类型，不再重复判断。
    window.setTitleBarOverlay({
      color: theme.color,
      symbolColor: theme.symbolColor,
      height: BROWSER_TABSTRIP_HEIGHT,
    });
  }

  function createWindow(options: { show: boolean }): void {
    const area = screen.getPrimaryDisplay().workArea;
    const width = clampDimension(DEFAULT_WIDTH, area.width, MIN_WIDTH);
    const height = clampDimension(DEFAULT_HEIGHT, area.height, MIN_HEIGHT);
    const useTitleBarOverlay = process.platform !== "darwin";
    const created = new BrowserWindow({
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + (area.height - height) / 2),
      width,
      height,
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      backgroundColor: "#ffffff",
      show: false,
      titleBarStyle: useTitleBarOverlay ? "hidden" : "hiddenInset",
      ...(useTitleBarOverlay
        ? {
            titleBarOverlay: {
              color: DEFAULT_TITLEBAR_COLOR,
              symbolColor: DEFAULT_TITLEBAR_SYMBOL_COLOR,
              height: BROWSER_TABSTRIP_HEIGHT,
            },
          }
        : {}),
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
    showOnReady = options.show;
    created.on("resize", () => windowSession.setContentBounds(created.getContentBounds()));
    created.on("enter-full-screen", () => sendState());
    created.on("leave-full-screen", () => sendState());
    created.once("ready-to-show", () => {
      readyToShow = true;
      if (rendererReady && showOnReady) showWhenReady();
    });
    created.on("closed", () => {
      if (windowRef !== created) return;
      windowSession.dispose();
      windowRef = undefined;
      session = undefined;
      rendererReady = false;
      readyToShow = false;
      showOnReady = false;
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
    moveTab,
    navigate,
    newTab,
    open,
    reload,
    selectTab,
    sendState,
    setChromeInsets,
    setTitleBarTheme,
    showTabMenu,
    toggleFullScreen,
    execute,
  };
}

function clampDimension(requested: number, available: number, minimum: number): number {
  const limit = Math.max(1, Math.floor(available - WORK_AREA_MARGIN));
  return Math.max(minimum, Math.min(Math.round(requested), limit));
}
