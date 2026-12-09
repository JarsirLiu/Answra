import {
  BROWSER_CHROME_HEIGHT,
  BROWSER_TABSTRIP_HEIGHT,
  BrowserChannels,
  parseBrowserTabId,
} from "@answra/shared";
import { BrowserWindow, WebContentsView } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface FakeContents {
  isDestroyed: () => boolean;
  setWindowOpenHandler: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  loadURL: ReturnType<typeof vi.fn>;
  getURL: () => string;
  canGoBack: () => boolean;
  canGoForward: () => boolean;
  goBack: ReturnType<typeof vi.fn>;
  goForward: ReturnType<typeof vi.fn>;
  reload: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  debugger: {
    isAttached: () => boolean;
    attach: ReturnType<typeof vi.fn>;
    detach: ReturnType<typeof vi.fn>;
    sendCommand: ReturnType<typeof vi.fn>;
  };
}

interface FakeView {
  webContents: FakeContents;
  setBounds: ReturnType<typeof vi.fn>;
}

interface FakeWindow {
  webContents: { send: ReturnType<typeof vi.fn> };
  contentView: {
    addChildView: ReturnType<typeof vi.fn>;
    removeChildView: ReturnType<typeof vi.fn>;
  };
  on: ReturnType<typeof vi.fn>;
  once: ReturnType<typeof vi.fn>;
  getContentBounds: () => { x: number; y: number; width: number; height: number };
  isVisible: () => boolean;
  isDestroyed: () => boolean;
  isFullScreen: () => boolean;
  setFullScreen: ReturnType<typeof vi.fn>;
  show: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  hide: ReturnType<typeof vi.fn>;
  loadFile: ReturnType<typeof vi.fn>;
  setTitleBarOverlay: ReturnType<typeof vi.fn>;
}

const mocks = vi.hoisted(() => ({
  window: undefined as unknown as FakeWindow,
  view: undefined as unknown as FakeView,
  workArea: { x: 0, y: 0, width: 1_600, height: 900 },
  listeners: new Map<string, (...args: unknown[]) => void>(),
}));

const menu = vi.hoisted(() => ({
  build: vi.fn(),
  popup: vi.fn(),
  writeText: vi.fn(),
}));

vi.mock("electron", () => ({
  app: { isPackaged: true },
  screen: { getPrimaryDisplay: () => ({ workArea: mocks.workArea }) },
  BrowserWindow: vi.fn(function (this: object) {
    return mocks.window ?? this;
  }),
  WebContentsView: vi.fn(function (this: object) {
    return mocks.view ?? this;
  }),
  Menu: {
    buildFromTemplate: menu.build.mockImplementation(() => ({ popup: menu.popup })),
  },
  clipboard: { writeText: menu.writeText },
}));

import { createBrowserWindowController } from "../src/main/browser/window/browserWindowController";

function createView(): FakeView {
  const listeners = mocks.listeners;
  return {
    setBounds: vi.fn(),
    webContents: {
      isDestroyed: () => false,
      setWindowOpenHandler: vi.fn(),
      on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        listeners.set(event, listener);
      }),
      loadURL: vi.fn(() => Promise.resolve()),
      getURL: () => "https://example.com/",
      canGoBack: () => true,
      canGoForward: () => true,
      goBack: vi.fn(),
      goForward: vi.fn(),
      reload: vi.fn(),
      close: vi.fn(),
      debugger: {
        isAttached: () => false,
        attach: vi.fn(),
        detach: vi.fn(),
        sendCommand: vi.fn(),
      },
    },
  };
}

function createWindow(): FakeWindow {
  let visible = false;
  let fullscreen = false;
  const onceListeners = new Map<string, () => void>();
  return {
    webContents: { send: vi.fn() },
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    on: vi.fn((event: string, listener: () => void) => {
      if (event === "resize") onceListeners.set(event, listener);
    }),
    once: vi.fn((event: string, listener: () => void) => {
      onceListeners.set(event, listener);
    }),
    getContentBounds: () => ({ x: 0, y: 0, width: 1_000, height: 700 }),
    isVisible: () => visible,
    isDestroyed: () => false,
    isFullScreen: () => fullscreen,
    setFullScreen: vi.fn((value: boolean) => {
      fullscreen = value;
    }),
    show: vi.fn(() => {
      visible = true;
    }),
    focus: vi.fn(),
    hide: vi.fn(() => {
      visible = false;
    }),
    loadFile: vi.fn(),
    setTitleBarOverlay: vi.fn(),
    // 测试通过触发 ready 事件模拟渲染器就绪。
    ...{ emitReady: () => onceListeners.get("ready-to-show")?.() },
  };
}

function createHost() {
  return {
    registerWindowSurface: vi.fn(),
    prepareWindowToShow: vi.fn(() => true),
    isStealthEnabled: vi.fn(() => false),
  };
}

describe("browser window controller", () => {
  beforeEach(() => {
    mocks.view = createView();
    mocks.window = createWindow();
    mocks.listeners.clear();
    menu.build.mockClear();
    menu.popup.mockClear();
    menu.writeText.mockClear();
  });

  it("registers the browser role and places the native view below the toolbar", () => {
    const host = createHost();
    const controller = createBrowserWindowController(host);

    controller.open();

    expect(host.registerWindowSurface).toHaveBeenCalledWith(mocks.window, {
      role: "browser",
      captureProtection: "stealth-only",
      failClosed: true,
    });
    expect(mocks.window.contentView.addChildView).toHaveBeenCalledWith(mocks.view);
    expect(mocks.view.setBounds).toHaveBeenCalledWith({
      x: 0,
      y: BROWSER_CHROME_HEIGHT,
      width: 1_000,
      height: 700 - BROWSER_CHROME_HEIGHT,
    });
    expect(mocks.window.loadFile).toHaveBeenCalled();
  });

  it("waits for renderer readiness before showing the window", () => {
    const host = createHost();
    const controller = createBrowserWindowController(host);
    controller.open();
    expect(mocks.window.show).not.toHaveBeenCalled();

    const ready = (mocks.window as FakeWindow & { emitReady: () => void }).emitReady;
    ready();
    controller.handleReady();

    expect(host.prepareWindowToShow).toHaveBeenCalledWith(mocks.window);
    expect(mocks.window.show).toHaveBeenCalled();
  });

  it("creates the browser window hidden for agent commands", async () => {
    const controller = createBrowserWindowController(createHost());

    const result = await controller.execute({ method: "list-tabs" });
    expect(result).toMatchObject({ ok: true, kind: "tabs" });

    (mocks.window as FakeWindow & { emitReady: () => void }).emitReady();
    controller.handleReady();

    expect(mocks.window.show).not.toHaveBeenCalled();
    expect(mocks.window.focus).not.toHaveBeenCalled();
  });

  it("shows the agent-created window when the user opens it", async () => {
    const controller = createBrowserWindowController(createHost());
    await controller.execute({ method: "list-tabs" });
    (mocks.window as FakeWindow & { emitReady: () => void }).emitReady();
    controller.handleReady();

    expect(controller.open()).toBe(true);

    expect(mocks.window.show).toHaveBeenCalled();
    expect(mocks.window.focus).toHaveBeenCalled();
  });

  it("keeps page timers running while the window stays hidden", async () => {
    const controller = createBrowserWindowController(createHost());
    await controller.execute({ method: "list-tabs" });

    expect(WebContentsView).toHaveBeenCalledWith(
      expect.objectContaining({
        webPreferences: expect.objectContaining({ backgroundThrottling: false }),
      }),
    );
  });

  it("rejects non-network addresses and publishes navigation facts", () => {
    const controller = createBrowserWindowController(createHost());
    controller.open();
    // 打开窗口会先加载内置新标签页，清掉这次内部导航再看用户输入是否被拒绝。
    mocks.view.webContents.loadURL.mockClear();

    controller.navigate("javascript:alert(1)");
    expect(mocks.view.webContents.loadURL).not.toHaveBeenCalled();

    controller.navigate("https://example.com/");
    expect(mocks.view.webContents.loadURL).toHaveBeenCalledWith("https://example.com/");
    expect(controller.getState().loading).toBe(true);

    mocks.listeners.get("did-navigate")?.();
    expect(controller.getState().url).toBe("https://example.com/");
  });

  it("uses the view history for back, forward and reload", () => {
    const controller = createBrowserWindowController(createHost());
    controller.open();

    controller.goBack();
    controller.goForward();
    controller.reload();

    expect(mocks.view.webContents.goBack).toHaveBeenCalled();
    expect(mocks.view.webContents.goForward).toHaveBeenCalled();
    expect(mocks.view.webContents.reload).toHaveBeenCalled();
  });

  it("sends page and tab state only to the browser renderer", () => {
    const controller = createBrowserWindowController(createHost());
    controller.open();
    controller.handleReady();
    controller.sendState();

    expect(mocks.window.webContents.send).toHaveBeenCalledWith(
      BrowserChannels.State,
      expect.objectContaining({ url: "https://example.com/", fullscreen: false }),
    );
    expect(mocks.window.webContents.send).toHaveBeenCalledWith(
      BrowserChannels.Tabs,
      expect.objectContaining({ activeTabId: "tab_1" }),
    );
  });

  it("opens a native tab menu and copies the tab link", () => {
    const controller = createBrowserWindowController(createHost());
    controller.open();

    controller.showTabMenu(parseBrowserTabId("tab_1"));

    expect(menu.build).toHaveBeenCalledOnce();
    const template = menu.build.mock.calls[0]?.[0] as Array<{
      label?: string;
      enabled?: boolean;
      click?: () => void;
    }>;
    expect(template.map((item) => item.label).filter(Boolean)).toEqual([
      "新建标签页",
      "重新加载",
      "复制链接",
      "关闭标签页",
    ]);
    const copy = template.find((item) => item.label === "复制链接");
    expect(copy?.enabled).toBe(true);
    copy?.click?.();
    expect(menu.writeText).toHaveBeenCalledWith("https://example.com/");
    expect(menu.popup).toHaveBeenCalledWith({ window: mocks.window });
  });

  it("refuses fullscreen under stealth and reports only the refusal flag", () => {
    const host = createHost();
    const controller = createBrowserWindowController(host);
    controller.open();

    // 全屏事实由窗口事件推送的 State 承载；同步返回值只回报是否被拒绝。
    expect(controller.toggleFullScreen()).toEqual({ blocked: false });
    expect(mocks.window.setFullScreen).toHaveBeenCalledWith(true);
    expect(controller.getState().fullscreen).toBe(true);

    host.isStealthEnabled.mockReturnValue(true);
    expect(controller.toggleFullScreen()).toEqual({ blocked: true });
    expect(mocks.window.setFullScreen).toHaveBeenCalledTimes(1);
  });

  it("uses a hidden title bar with native controls and follows chrome insets", () => {
    const controller = createBrowserWindowController(createHost());
    controller.open();

    expect(BrowserWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        titleBarStyle: "hidden",
        titleBarOverlay: expect.objectContaining({ height: BROWSER_TABSTRIP_HEIGHT }),
      }),
    );

    controller.setChromeInsets({ top: 96, bottom: 24, left: 40, right: 8 });
    expect(mocks.view.setBounds).toHaveBeenLastCalledWith({
      x: 40,
      y: 96,
      width: 1_000 - 40 - 8,
      height: 700 - 96 - 24,
    });

    controller.setTitleBarTheme({ color: "rgb(1, 2, 3)", symbolColor: "#343a40" });
    expect(mocks.window.setTitleBarOverlay).toHaveBeenCalledWith({
      color: "rgb(1, 2, 3)",
      symbolColor: "#343a40",
      height: BROWSER_TABSTRIP_HEIGHT,
    });
  });
});
