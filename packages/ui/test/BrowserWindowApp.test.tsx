import type { BrowserWindowState, DesktopBridge } from "@answra/shared";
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

function createBridge() {
  let listener: ((next: BrowserWindowState) => void) | undefined;
  return {
    bridge: {
      close: vi.fn(),
      fitContent: vi.fn(),
      requestBrowserState: vi.fn(),
      onBrowserState: vi.fn((next: (nextState: BrowserWindowState) => void) => {
        listener = next;
        return () => {
          listener = undefined;
        };
      }),
      navigateBrowser: vi.fn(),
      browserBack: vi.fn(),
      browserForward: vi.fn(),
      browserReload: vi.fn(),
      closeBrowserWindow: vi.fn(),
      toggleBrowserFullscreen: vi.fn(() => Promise.resolve({ fullscreen: false, blocked: false })),
    } satisfies Partial<DesktopBridge>,
    emit: (next: BrowserWindowState) => {
      act(() => listener?.(next));
    },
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
});
