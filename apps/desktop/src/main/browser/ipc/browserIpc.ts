/** 浏览器浮窗 IPC：只有主窗口能请求打开，只有浏览器窗口能操作自身页面。 */
import { BrowserChannels, parseBrowserUrl } from "@answra/shared";
import { ipcMain } from "electron";
import {
  browserBack,
  browserForward,
  browserReload,
  closeBrowserWindow,
  getWindow,
  isBrowserWindowFromSender,
  isWindowFromSender,
  navigateBrowser,
  openBrowserWindow,
  sendBrowserState,
  toggleBrowserFullscreen,
} from "../../window";

export function registerBrowserIpc(): void {
  ipcMain.handle(BrowserChannels.Open, (event) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用");
    return openBrowserWindow();
  });

  ipcMain.on(BrowserChannels.Ready, (event) => {
    if (!isBrowserWindowFromSender(event)) return;
    sendBrowserState();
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
