/** 浏览器视图在 answer/full 两种 preload 入口下都要拿到完整 bridge；
    这里锁住 answer 入口，避免「tab 收不到、按钮全失效」再次回归。 */
import { BrowserChannels } from "@answra/shared";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  let exposed: Record<string, unknown> | undefined;
  return {
    getExposed: () => exposed,
    exposeInMainWorld: vi.fn((_key: string, value: Record<string, unknown>) => {
      exposed = value;
    }),
    send: vi.fn(),
    invoke: vi.fn(() => Promise.resolve({ opened: true })),
    on: vi.fn(),
    removeListener: vi.fn(),
  };
});

vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: mocks.exposeInMainWorld },
  ipcRenderer: {
    send: mocks.send,
    invoke: mocks.invoke,
    on: mocks.on,
    removeListener: mocks.removeListener,
  },
}));

await import("../src/preload/answer");

type BrowserBridge = {
  openBrowserWindow: () => Promise<{ opened: boolean }>;
  onBrowserState: (listener: (state: unknown) => void) => () => void;
  requestBrowserState: () => void;
  closeBrowserWindow: () => void;
  navigateBrowser: (url: string) => void;
  browserBack: () => void;
  browserForward: () => void;
  browserReload: () => void;
  toggleBrowserFullscreen: () => Promise<{ fullscreen: boolean; blocked: boolean }>;
  onBrowserTabs: (listener: (state: unknown) => void) => () => void;
  newBrowserTab: (url?: string) => void;
  closeBrowserTab: (tabId: string) => void;
  selectBrowserTab: (tabId: string) => void;
};

function bridge(): BrowserBridge {
  const exposed = mocks.getExposed();
  if (!exposed) throw new Error("answer preload did not expose a bridge");
  return exposed as unknown as BrowserBridge;
}

describe("answer preload browser bridge", () => {
  it("exposes every browser method the browser window depends on", () => {
    const api = bridge();
    const methods: (keyof BrowserBridge)[] = [
      "openBrowserWindow",
      "onBrowserState",
      "requestBrowserState",
      "closeBrowserWindow",
      "navigateBrowser",
      "browserBack",
      "browserForward",
      "browserReload",
      "toggleBrowserFullscreen",
      "onBrowserTabs",
      "newBrowserTab",
      "closeBrowserTab",
      "selectBrowserTab",
    ];
    for (const method of methods) expect(typeof api[method]).toBe("function");
  });

  it("forwards navigation and tab actions through the browser channels", () => {
    const api = bridge();
    mocks.send.mockClear();

    api.requestBrowserState();
    api.navigateBrowser("https://example.com");
    api.newBrowserTab();
    api.closeBrowserTab("tab_1");
    api.selectBrowserTab("tab_2");

    expect(mocks.send).toHaveBeenCalledWith(BrowserChannels.Ready);
    expect(mocks.send).toHaveBeenCalledWith(BrowserChannels.Navigate, {
      url: "https://example.com",
    });
    expect(mocks.send).toHaveBeenCalledWith(BrowserChannels.NewTab, { url: undefined });
    expect(mocks.send).toHaveBeenCalledWith(BrowserChannels.CloseTab, { tabId: "tab_1" });
    expect(mocks.send).toHaveBeenCalledWith(BrowserChannels.SelectTab, { tabId: "tab_2" });
  });

  it("subscribes and unsubscribes browser state and tabs listeners", () => {
    const api = bridge();
    mocks.on.mockClear();
    mocks.removeListener.mockClear();

    const stopState = api.onBrowserState(() => {});
    const stopTabs = api.onBrowserTabs(() => {});

    expect(mocks.on).toHaveBeenCalledWith(BrowserChannels.State, expect.any(Function));
    expect(mocks.on).toHaveBeenCalledWith(BrowserChannels.Tabs, expect.any(Function));
    stopState();
    stopTabs();
    expect(mocks.removeListener).toHaveBeenCalledWith(BrowserChannels.State, expect.any(Function));
    expect(mocks.removeListener).toHaveBeenCalledWith(BrowserChannels.Tabs, expect.any(Function));
  });
});
