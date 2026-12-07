import { BrowserChannels } from "@answra/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, payload?: unknown) => unknown>(),
  openBrowserWindow: vi.fn(() => ({ opened: true })),
  navigateBrowser: vi.fn(),
  toggleBrowserFullscreen: vi.fn(() => ({ blocked: false })),
  openBrowserTab: vi.fn(() => true),
  closeBrowserTab: vi.fn(() => true),
  selectBrowserTab: vi.fn(() => true),
  moveBrowserTab: vi.fn(() => true),
  showBrowserTabMenu: vi.fn(),
  handleBrowserReady: vi.fn(),
  sendBrowserState: vi.fn(),
  setBrowserChromeInsets: vi.fn(),
  setBrowserTitleBarTheme: vi.fn(),
}));

vi.mock("electron", () => ({
  ipcMain: {
    handle: vi.fn((channel: string, listener: (event: unknown) => unknown) => {
      mocks.handlers.set(channel, listener);
    }),
    on: vi.fn((channel: string, listener: (event: unknown, payload?: unknown) => void) => {
      mocks.handlers.set(channel, listener);
    }),
  },
}));

vi.mock("../src/main/window", () => ({
  getWindow: () => ({ id: "main" }),
  isWindowFromSender: (_window: unknown, event: { sender: unknown }) => event.sender === "main",
  isBrowserWindowFromSender: (event: { sender: unknown }) => event.sender === "browser",
  openBrowserWindow: mocks.openBrowserWindow,
  closeBrowserWindow: vi.fn(),
  navigateBrowser: mocks.navigateBrowser,
  browserBack: vi.fn(),
  browserForward: vi.fn(),
  browserReload: vi.fn(),
  toggleBrowserFullscreen: mocks.toggleBrowserFullscreen,
  openBrowserTab: mocks.openBrowserTab,
  closeBrowserTab: mocks.closeBrowserTab,
  selectBrowserTab: mocks.selectBrowserTab,
  moveBrowserTab: mocks.moveBrowserTab,
  showBrowserTabMenu: mocks.showBrowserTabMenu,
  handleBrowserReady: mocks.handleBrowserReady,
  sendBrowserState: mocks.sendBrowserState,
  setBrowserChromeInsets: mocks.setBrowserChromeInsets,
  setBrowserTitleBarTheme: mocks.setBrowserTitleBarTheme,
}));

import { registerBrowserIpc } from "../src/main/browser/ipc/browserIpc";

describe("browser IPC", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.openBrowserWindow.mockClear();
    mocks.navigateBrowser.mockClear();
    mocks.toggleBrowserFullscreen.mockClear();
    mocks.openBrowserTab.mockClear();
    mocks.closeBrowserTab.mockClear();
    mocks.selectBrowserTab.mockClear();
    mocks.moveBrowserTab.mockClear();
    mocks.showBrowserTabMenu.mockClear();
    mocks.handleBrowserReady.mockClear();
    mocks.sendBrowserState.mockClear();
    mocks.setBrowserChromeInsets.mockClear();
    mocks.setBrowserTitleBarTheme.mockClear();
    registerBrowserIpc();
  });

  it("opens the state/tabs push channel when the browser renderer reports ready", () => {
    const ready = mocks.handlers.get(BrowserChannels.Ready);
    ready?.({ sender: "main" });
    expect(mocks.handleBrowserReady).not.toHaveBeenCalled();

    ready?.({ sender: "browser" });
    // 只 sendState 会在 rendererReady=false 时被 controller 丢弃，必须走 handleReady。
    expect(mocks.handleBrowserReady).toHaveBeenCalledOnce();
    expect(mocks.sendBrowserState).not.toHaveBeenCalled();
  });

  it("allows only the main window to request opening the browser", () => {
    const open = mocks.handlers.get(BrowserChannels.Open);
    expect(open?.({ sender: "main" })).toEqual({ opened: true });
    expect(() => open?.({ sender: "browser" })).toThrow("非法调用");
  });

  it("allows only the browser window to navigate and rejects invalid addresses", () => {
    const navigate = mocks.handlers.get(BrowserChannels.Navigate);
    navigate?.({ sender: "main" }, { url: "https://example.com/" });
    expect(mocks.navigateBrowser).not.toHaveBeenCalled();

    navigate?.({ sender: "browser" }, { url: "javascript:alert(1)" });
    expect(mocks.navigateBrowser).not.toHaveBeenCalled();

    navigate?.({ sender: "browser" }, { url: "https://example.com/" });
    expect(mocks.navigateBrowser).toHaveBeenCalledWith("https://example.com/");
  });

  it("allows only the browser window to toggle fullscreen", () => {
    const fullscreen = mocks.handlers.get(BrowserChannels.Fullscreen);
    expect(() => fullscreen?.({ sender: "main" })).toThrow("非法调用");
    expect(fullscreen?.({ sender: "browser" })).toEqual({ blocked: false });
    expect(mocks.toggleBrowserFullscreen).toHaveBeenCalledOnce();
  });

  it("opens tabs only from the browser window with a valid address", () => {
    const newTab = mocks.handlers.get(BrowserChannels.NewTab);
    newTab?.({ sender: "main" }, {});
    expect(mocks.openBrowserTab).not.toHaveBeenCalled();

    newTab?.({ sender: "browser" }, { url: "javascript:alert(1)" });
    expect(mocks.openBrowserTab).not.toHaveBeenCalled();

    newTab?.({ sender: "browser" }, { url: undefined });
    expect(mocks.openBrowserTab).toHaveBeenLastCalledWith(undefined);

    newTab?.({ sender: "browser" }, { url: "https://example.com/" });
    expect(mocks.openBrowserTab).toHaveBeenLastCalledWith("https://example.com/");
  });

  it("closes and selects tabs only with a well-formed tab id", () => {
    const close = mocks.handlers.get(BrowserChannels.CloseTab);
    const select = mocks.handlers.get(BrowserChannels.SelectTab);

    close?.({ sender: "browser" }, { tabId: "page-1" });
    expect(mocks.closeBrowserTab).not.toHaveBeenCalled();

    close?.({ sender: "main" }, { tabId: "tab_1" });
    expect(mocks.closeBrowserTab).not.toHaveBeenCalled();

    close?.({ sender: "browser" }, { tabId: "tab_1" });
    expect(mocks.closeBrowserTab).toHaveBeenCalledWith("tab_1");

    select?.({ sender: "browser" }, { tabId: "tab_2" });
    expect(mocks.selectBrowserTab).toHaveBeenCalledWith("tab_2");
  });

  it("moves tabs and opens tab menus only from the browser window", () => {
    const move = mocks.handlers.get(BrowserChannels.MoveTab);
    const menuHandler = mocks.handlers.get(BrowserChannels.ContextMenu);

    move?.({ sender: "main" }, { tabId: "tab_1", toIndex: 0 });
    expect(mocks.moveBrowserTab).not.toHaveBeenCalled();

    move?.({ sender: "browser" }, { tabId: "tab_1", toIndex: -1 });
    move?.({ sender: "browser" }, { tabId: "tab_1", toIndex: 1.5 });
    move?.({ sender: "browser" }, { tabId: "tab_1", toIndex: 99 });
    move?.({ sender: "browser" }, { tabId: "page-1", toIndex: 0 });
    expect(mocks.moveBrowserTab).not.toHaveBeenCalled();

    move?.({ sender: "browser" }, { tabId: "tab_1", toIndex: 2 });
    expect(mocks.moveBrowserTab).toHaveBeenCalledWith("tab_1", 2);

    menuHandler?.({ sender: "main" }, { tabId: "tab_1" });
    expect(mocks.showBrowserTabMenu).not.toHaveBeenCalled();

    menuHandler?.({ sender: "browser" }, { tabId: "tab_1" });
    expect(mocks.showBrowserTabMenu).toHaveBeenCalledWith("tab_1");
  });

  it("accepts chrome layout and title bar theme only from the browser window", () => {
    const layout = mocks.handlers.get(BrowserChannels.Layout);
    layout?.({ sender: "main" }, { top: 80, bottom: 0, left: 0, right: 0 });
    expect(mocks.setBrowserChromeInsets).not.toHaveBeenCalled();

    layout?.({ sender: "browser" }, { top: -1, bottom: 0, left: 0, right: 0 });
    expect(mocks.setBrowserChromeInsets).not.toHaveBeenCalled();

    layout?.({ sender: "browser" }, { top: 80, bottom: 0, left: 0, right: 0 });
    expect(mocks.setBrowserChromeInsets).toHaveBeenCalledWith({
      top: 80,
      bottom: 0,
      left: 0,
      right: 0,
    });

    const theme = mocks.handlers.get(BrowserChannels.TitleBarTheme);
    theme?.({ sender: "browser" }, { color: "red;", symbolColor: "#000" });
    expect(mocks.setBrowserTitleBarTheme).not.toHaveBeenCalled();

    theme?.({ sender: "browser" }, { color: "rgb(1, 2, 3)", symbolColor: "#343a40" });
    expect(mocks.setBrowserTitleBarTheme).toHaveBeenCalledWith({
      color: "rgb(1, 2, 3)",
      symbolColor: "#343a40",
    });
  });
});
