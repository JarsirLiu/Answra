import { BrowserChannels } from "@answra/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, payload?: unknown) => unknown>(),
  openBrowserWindow: vi.fn(() => ({ opened: true })),
  navigateBrowser: vi.fn(),
  toggleBrowserFullscreen: vi.fn(() => ({ fullscreen: true, blocked: false })),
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
  sendBrowserState: vi.fn(),
}));

import { registerBrowserIpc } from "../src/main/browser/ipc/browserIpc";

describe("browser IPC", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.openBrowserWindow.mockClear();
    mocks.navigateBrowser.mockClear();
    mocks.toggleBrowserFullscreen.mockClear();
    registerBrowserIpc();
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
    expect(fullscreen?.({ sender: "browser" })).toEqual({ fullscreen: true, blocked: false });
    expect(mocks.toggleBrowserFullscreen).toHaveBeenCalledOnce();
  });
});
