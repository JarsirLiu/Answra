/** 浏览器浮窗 IPC：只有主窗口能请求打开，只有浏览器窗口能操作自身页面与标签。 */
import {
  BrowserChannels,
  type BrowserTabId,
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
  navigateBrowser,
  openBrowserTab,
  openBrowserWindow,
  selectBrowserTab,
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

function isNavigateRequest(payload: unknown): payload is { url: string } {
  return (
    typeof payload === "object" &&
    payload !== null &&
    "url" in payload &&
    typeof payload.url === "string" &&
    parseBrowserUrl(payload.url) !== undefined
  );
}
