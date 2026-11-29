import {
  BROWSER_TAB_MAX_COUNT,
  type BrowserTabsState,
  type BrowserWindowState,
  type DesktopBridge,
  parseBrowserTabId,
} from "@answra/shared";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BrowserWindowApp } from "../src/surfaces/BrowserWindowApp";

const state: BrowserWindowState = {
  url: "https://example.com/",
  canGoBack: true,
  canGoForward: false,
  loading: false,
  fullscreen: false,
};

function tabState(activeIndex: number, count = 2): BrowserTabsState {
  const tabs = Array.from({ length: count }, (_, index) => ({
    tabId: parseBrowserTabId(`tab_${index + 1}`),
    title: `页面${index + 1}`,
    url: `https://example.com/${index + 1}`,
    loading: false,
    active: index === activeIndex,
  }));
  return { tabs, activeTabId: parseBrowserTabId(`tab_${activeIndex + 1}`) };
}

function createBridge() {
  const listeners: {
    state?: (next: BrowserWindowState) => void;
    tabs?: (next: BrowserTabsState) => void;
  } = {};
  const stopState = vi.fn(() => {
    listeners.state = undefined;
  });
  const stopTabs = vi.fn(() => {
    listeners.tabs = undefined;
  });
  return {
    bridge: {
      close: vi.fn(),
      fitContent: vi.fn(),
      requestBrowserState: vi.fn(),
      onBrowserState: vi.fn((next: (nextState: BrowserWindowState) => void) => {
        listeners.state = next;
        return stopState;
      }),
      onBrowserTabs: vi.fn((next: (nextState: BrowserTabsState) => void) => {
        listeners.tabs = next;
        return stopTabs;
      }),
      navigateBrowser: vi.fn(),
      browserBack: vi.fn(),
      browserForward: vi.fn(),
      browserReload: vi.fn(),
      closeBrowserWindow: vi.fn(),
      toggleBrowserFullscreen: vi.fn(() => Promise.resolve({ fullscreen: false, blocked: false })),
      newBrowserTab: vi.fn(),
      closeBrowserTab: vi.fn(),
      selectBrowserTab: vi.fn(),
    } satisfies Partial<DesktopBridge>,
    emit: (next: BrowserWindowState) => {
      act(() => listeners.state?.(next));
    },
    emitTabs: (next: BrowserTabsState) => {
      act(() => listeners.tabs?.(next));
    },
    stopState,
    stopTabs,
  };
}

describe("browser window app", () => {
  it("subscribes to page facts and forwards toolbar controls", () => {
    const { bridge, emit } = createBridge();
    render(<BrowserWindowApp bridge={bridge as DesktopBridge} />);
    expect(bridge.requestBrowserState).toHaveBeenCalledOnce();

    emit(state);
    expect(screen.getByRole("textbox", { name: "地址栏" })).toHaveValue(state.url);

    fireEvent.click(screen.getByRole("button", { name: "后退" }));
    fireEvent.click(screen.getByRole("button", { name: "前进" }));
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭浏览器面板" }));

    expect(bridge.browserBack).toHaveBeenCalledOnce();
    expect(bridge.browserForward).toHaveBeenCalledOnce();
    expect(bridge.browserReload).toHaveBeenCalledOnce();
    expect(bridge.closeBrowserWindow).toHaveBeenCalledOnce();
  });

  it("submits the address bar and shows a bounded navigation error", () => {
    const { bridge, emit } = createBridge();
    render(<BrowserWindowApp bridge={bridge as DesktopBridge} />);

    const address = screen.getByRole("textbox", { name: "地址栏" });
    fireEvent.change(address, { target: { value: "https://example.org/docs" } });
    fireEvent.submit(address.closest("form") as HTMLFormElement);
    expect(bridge.navigateBrowser).toHaveBeenCalledWith("https://example.org/docs");

    emit({ ...state, error: "navigation-failed" });
    expect(screen.getByRole("status")).toHaveTextContent("加载失败");
  });

  it("routes search words to the fixed search endpoint and shows a browser-style placeholder", () => {
    const { bridge } = createBridge();
    render(<BrowserWindowApp bridge={bridge as DesktopBridge} />);

    const address = screen.getByRole("textbox", { name: "地址栏" });
    expect(address).toHaveAttribute("placeholder", "搜索或输入 Web 地址");

    fireEvent.change(address, { target: { value: "今天天气怎么样" } });
    fireEvent.submit(address.closest("form") as HTMLFormElement);
    // 搜索词必须开新标签页，保留用户当前页面；直接网址才在当前标签导航。
    expect(bridge.newBrowserTab).toHaveBeenCalledWith(
      `https://www.bing.com/search?q=${encodeURIComponent("今天天气怎么样")}`,
    );
    expect(bridge.navigateBrowser).not.toHaveBeenCalled();
  });

  it("toggles fullscreen and reports stealth refusal", async () => {
    const { bridge, emit } = createBridge();
    render(<BrowserWindowApp bridge={bridge as DesktopBridge} />);
    emit(state);

    fireEvent.click(screen.getByRole("button", { name: "进入全屏" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(bridge.toggleBrowserFullscreen).toHaveBeenCalledOnce();

    emit({ ...state, fullscreen: true });
    fireEvent.click(screen.getByRole("button", { name: "退出全屏" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(bridge.toggleBrowserFullscreen).toHaveBeenCalledTimes(2);

    bridge.toggleBrowserFullscreen.mockResolvedValueOnce({ fullscreen: false, blocked: true });
    fireEvent.click(screen.getByRole("button", { name: "退出全屏" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole("status")).toHaveTextContent("隐身模式不支持全屏");
  });

  it("renders tab facts, marks the active tab and switches on click", () => {
    const { bridge, emitTabs } = createBridge();
    render(<BrowserWindowApp bridge={bridge as DesktopBridge} />);

    emitTabs(tabState(1));

    expect(screen.getByRole("navigation", { name: "标签页" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "页面2" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "页面1" })).not.toHaveAttribute("aria-current");

    fireEvent.click(screen.getByRole("button", { name: "页面1" }));
    expect(bridge.selectBrowserTab).toHaveBeenCalledWith("tab_1");
  });

  it("closes tabs, opens new ones and stops at the tab limit", () => {
    const { bridge, emitTabs } = createBridge();
    render(<BrowserWindowApp bridge={bridge as DesktopBridge} />);

    fireEvent.click(screen.getByRole("button", { name: "新建标签页" }));
    expect(bridge.newBrowserTab).toHaveBeenCalledOnce();

    emitTabs(tabState(0));
    fireEvent.click(screen.getByRole("button", { name: "关闭标签页：页面1" }));
    expect(bridge.closeBrowserTab).toHaveBeenCalledWith("tab_1");
    expect(bridge.newBrowserTab).toHaveBeenCalledOnce();

    emitTabs(tabState(0, BROWSER_TAB_MAX_COUNT));
    expect(screen.getByRole("button", { name: "新建标签页" })).toBeDisabled();
  });

  it("falls back to the address and a placeholder for untitled tabs", () => {
    const { bridge, emitTabs } = createBridge();
    render(<BrowserWindowApp bridge={bridge as DesktopBridge} />);

    emitTabs({
      activeTabId: parseBrowserTabId("tab_1"),
      tabs: [
        {
          tabId: parseBrowserTabId("tab_1"),
          title: "",
          url: "https://docs.test/",
          loading: false,
          active: true,
        },
        {
          tabId: parseBrowserTabId("tab_2"),
          title: "",
          url: "",
          loading: false,
          active: false,
        },
      ],
    });

    expect(screen.getByRole("button", { name: "https://docs.test/" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("button", { name: "新标签页" })).toBeInTheDocument();
  });

  it("shows the real site favicon and falls back to a globe on failure", () => {
    const { bridge, emitTabs } = createBridge();
    render(<BrowserWindowApp bridge={bridge as DesktopBridge} />);

    emitTabs({
      activeTabId: parseBrowserTabId("tab_1"),
      tabs: [
        {
          tabId: parseBrowserTabId("tab_1"),
          title: "有图标",
          url: "https://a.test/",
          loading: false,
          active: true,
          favicon: "https://a.test/favicon.ico",
        },
        {
          tabId: parseBrowserTabId("tab_2"),
          title: "无图标",
          url: "https://b.test/",
          loading: false,
          active: false,
        },
      ],
    });

    const withIcon = screen.getByRole("button", { name: "有图标" });
    const image = withIcon.querySelector("img");
    expect(image).toHaveAttribute("src", "https://a.test/favicon.ico");
    expect(image).toHaveAttribute("referrerPolicy", "no-referrer");

    const withoutIcon = screen.getByRole("button", { name: "无图标" });
    expect(withoutIcon.querySelector("img")).toBeNull();
    expect(withoutIcon.querySelector("svg")).not.toBeNull();

    if (!image) throw new Error("missing favicon image");
    fireEvent.error(image);
    expect(screen.getByRole("button", { name: "有图标" }).querySelector("svg")).not.toBeNull();
  });

  it("unsubscribes both page and tab listeners on unmount", () => {
    const { bridge, stopState, stopTabs } = createBridge();
    const { unmount } = render(<BrowserWindowApp bridge={bridge as DesktopBridge} />);

    unmount();

    expect(stopState).toHaveBeenCalledOnce();
    expect(stopTabs).toHaveBeenCalledOnce();
  });
});
