/** 浏览器浮窗 IPC：只有主窗口能请求打开，只有浏览器窗口能操作自身页面与标签。 */
import {
  BROWSER_TAB_MAX_COUNT,
  BrowserChannels,
  type BrowserChromeInsets,
  type BrowserTabId,
  type BrowserTitleBarTheme,
  isBrowserTabId,
  parseBrowserUrl,
} from "@answra/shared";
import { ipcMain } from "electron";
import {
  browserBack,
  browserForward,
  browserReload,
  closeBrowserTab,
  closeBrowserWindow,
  getWindow,
  handleBrowserReady,
  isBrowserWindowFromSender,
  isWindowFromSender,
  moveBrowserTab,
  navigateBrowser,
  openBrowserTab,
  openBrowserWindow,
  selectBrowserTab,
  setBrowserChromeInsets,
  setBrowserTitleBarTheme,
  showBrowserTabMenu,
  toggleBrowserFullscreen,
} from "../../window";

export function registerBrowserIpc(): void {
  ipcMain.handle(BrowserChannels.Open, (event) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用");
    return openBrowserWindow();
  });

  ipcMain.on(BrowserChannels.Ready, (event) => {
    if (!isBrowserWindowFromSender(event)) return;
    // 只调 sendState 是无效的：controller 在未 handleReady 前会丢弃所有推送。
    handleBrowserReady();
  });

  ipcMain.on(BrowserChannels.Close, (event) => {
    if (!isBrowserWindowFromSender(event)) return;
    closeBrowserWindow();
  });

  ipcMain.on(BrowserChannels.Navigate, (event, payload: unknown) => {
    if (!isBrowserWindowFromSender(event) || !isNavigateRequest(payload)) return;
    navigateBrowser(payload.url);
  });

  ipcMain.on(BrowserChannels.Back, (event) => {
    if (!isBrowserWindowFromSender(event)) return;
    browserBack();
  });

  ipcMain.on(BrowserChannels.Forward, (event) => {
    if (!isBrowserWindowFromSender(event)) return;
    browserForward();
  });

  ipcMain.on(BrowserChannels.Reload, (event) => {
    if (!isBrowserWindowFromSender(event)) return;
    browserReload();
  });

  ipcMain.handle(BrowserChannels.Fullscreen, (event) => {
    if (!isBrowserWindowFromSender(event)) throw new Error("非法调用");
    return toggleBrowserFullscreen();
  });

  ipcMain.on(BrowserChannels.NewTab, (event, payload: unknown) => {
    if (!isBrowserWindowFromSender(event) || !isNewTabRequest(payload)) return;
    openBrowserTab(payload.url);
  });

  ipcMain.on(BrowserChannels.CloseTab, (event, payload: unknown) => {
    if (!isBrowserWindowFromSender(event) || !isTabRequest(payload)) return;
    closeBrowserTab(payload.tabId);
  });

  ipcMain.on(BrowserChannels.SelectTab, (event, payload: unknown) => {
    if (!isBrowserWindowFromSender(event) || !isTabRequest(payload)) return;
    selectBrowserTab(payload.tabId);
  });

  ipcMain.on(BrowserChannels.MoveTab, (event, payload: unknown) => {
    if (!isBrowserWindowFromSender(event) || !isMoveTabRequest(payload)) return;
    moveBrowserTab(payload.tabId, payload.toIndex);
  });

  ipcMain.on(BrowserChannels.ContextMenu, (event, payload: unknown) => {
    if (!isBrowserWindowFromSender(event) || !isTabRequest(payload)) return;
    showBrowserTabMenu(payload.tabId);
  });

  ipcMain.on(BrowserChannels.Layout, (event, payload: unknown) => {
    if (!isBrowserWindowFromSender(event) || !isChromeInsets(payload)) return;
    setBrowserChromeInsets(payload);
  });

  ipcMain.on(BrowserChannels.TitleBarTheme, (event, payload: unknown) => {
    if (!isBrowserWindowFromSender(event) || !isTitleBarTheme(payload)) return;
    setBrowserTitleBarTheme(payload);
  });
}

function isNewTabRequest(payload: unknown): payload is { url?: string } {
  if (typeof payload !== "object" || payload === null || !("url" in payload)) return false;
  const { url } = payload as { url?: unknown };
  return url === undefined || (typeof url === "string" && parseBrowserUrl(url) !== undefined);
}

function isTabRequest(payload: unknown): payload is { tabId: BrowserTabId } {
  if (typeof payload !== "object" || payload === null || !("tabId" in payload)) return false;
  return isBrowserTabId((payload as { tabId?: unknown }).tabId);
}

/** 目标下标必须在当前标签上限内；真实布局长度由 agent 规则再校验一次。 */
function isMoveTabRequest(payload: unknown): payload is { tabId: BrowserTabId; toIndex: number } {
  if (!isTabRequest(payload) || !("toIndex" in payload)) return false;
  const { toIndex } = payload as { toIndex?: unknown };
  return (
    typeof toIndex === "number" &&
    Number.isInteger(toIndex) &&
    toIndex >= 0 &&
    toIndex < BROWSER_TAB_MAX_COUNT
  );
}

function isNavigateRequest(payload: unknown): payload is { url: string } {
  return (
    typeof payload === "object" &&
    payload !== null &&
    "url" in payload &&
    typeof payload.url === "string" &&
    parseBrowserUrl(payload.url) !== undefined
  );
}

/** chrome 边距来自渲染器测量：只接受有限非负数，主进程再做一次归一。 */
function isChromeInsets(payload: unknown): payload is BrowserChromeInsets {
  if (typeof payload !== "object" || payload === null) return false;
  const { top, bottom, left, right } = payload as Record<string, unknown>;
  return [top, bottom, left, right].every(
    (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 10_000,
  );
}

/** 标题栏颜色只接受常见 CSS 颜色函数/十六进制，长度受限。 */
function isTitleBarTheme(payload: unknown): payload is BrowserTitleBarTheme {
  if (typeof payload !== "object" || payload === null) return false;
  const { color, symbolColor } = payload as Record<string, unknown>;
  const isColor = (value: unknown): value is string =>
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 64 &&
    /^(?:#[0-9a-f]{3,8}|(?:rgb|hsl|color)\([0-9a-z%.,\s/+-]+\))$/i.test(value);
  return isColor(color) && isColor(symbolColor);
}
