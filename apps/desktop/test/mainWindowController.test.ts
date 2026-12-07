import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Bounds = { x: number; y: number; width: number; height: number };

const electronState = vi.hoisted(() => ({
  windows: [] as Array<{
    emit: (event: string) => boolean;
    show: ReturnType<typeof vi.fn>;
    showInactive: ReturnType<typeof vi.fn>;
    options: Record<string, unknown>;
    isFocusable: ReturnType<typeof vi.fn>;
    setFocusable: ReturnType<typeof vi.fn>;
    bounds: Bounds;
    setPosition: ReturnType<typeof vi.fn>;
  }>,
  displayWorkArea: { x: 0, y: 0, width: 1280, height: 800 },
  cursorDisplayWorkArea: { x: 0, y: 0, width: 1280, height: 800 },
  screenListeners: [] as Array<{ event: string; listener: () => void }>,
}));

vi.mock("electron", async () => {
  const { EventEmitter: MockEventEmitter } = await import("node:events");
  class MockBrowserWindow extends MockEventEmitter {
    static getFocusedWindow = vi.fn(() => undefined);
    id = 1;
    webContents = Object.assign(new MockEventEmitter(), {
      setWindowOpenHandler: vi.fn(),
    });
    show = vi.fn();
    showInactive = vi.fn();
    options: Record<string, unknown>;
    bounds: Bounds;
    loadFile = vi.fn();
    loadURL = vi.fn();
    getBounds = vi.fn(() => this.bounds);
    isDestroyed = vi.fn(() => false);
    isVisible = vi.fn(() => true);
    isFocused = vi.fn(() => false);
    isFocusable = vi.fn(() => false);
    setBounds = vi.fn((next: Bounds) => {
      this.bounds = next;
    });
    setPosition = vi.fn((x: number, y: number) => {
      this.bounds = { ...this.bounds, x, y };
    });
    setFocusable = vi.fn();

    constructor(options: Record<string, unknown>) {
      super();
      this.options = options;
      this.bounds = {
        x: Number(options.x ?? 0),
        y: Number(options.y ?? 0),
        width: Number(options.width ?? 340),
        height: Number(options.height ?? 60),
      };
      electronState.windows.push(this);
    }
  }

  return {
    app: { isPackaged: false, getAppPath: () => "C:/app" },
    BrowserWindow: MockBrowserWindow,
    screen: {
      getPrimaryDisplay: () => ({ workArea: electronState.displayWorkArea }),
      getDisplayMatching: () => ({ workArea: electronState.displayWorkArea }),
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      getDisplayNearestPoint: () => ({ workArea: electronState.cursorDisplayWorkArea }),
      on: (event: string, listener: () => void) => {
        electronState.screenListeners.push({ event, listener });
      },
      removeListener: (event: string, listener: () => void) => {
        electronState.screenListeners = electronState.screenListeners.filter(
          (entry) => entry.event !== event || entry.listener !== listener,
        );
      },
    },
  };
});

vi.mock("../src/main/windowForeground", () => ({
  describeForegroundWindow: vi.fn(() => ({})),
  isCurrentProcessForeground: vi.fn(() => false),
}));

import { createMainWindowController } from "../src/main/mainWindowController";

const originalPlatform = process.platform;

describe.each([
  { platform: "darwin", windowType: "panel", focusable: undefined },
  { platform: "win32", windowType: undefined, focusable: false },
  { platform: "linux", windowType: undefined, focusable: undefined },
])("main window initial display on $platform", ({ platform, windowType, focusable }) => {
  beforeEach(() => {
    electronState.windows = [];
    electronState.displayWorkArea = { x: 0, y: 0, width: 1280, height: 800 };
    electronState.cursorDisplayWorkArea = { x: 0, y: 0, width: 1280, height: 800 };
    electronState.screenListeners = [];
    Object.defineProperty(process, "platform", { value: platform });
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
  });

  it("shows the first window without activating it", () => {
    const controller = createMainWindowController({
      registerWindowSurface: vi.fn(),
      prepareWindowToShow: vi.fn(() => true),
      onClosed: vi.fn(),
    });

    const window = controller.create();
    window.emit("ready-to-show");

    expect(window.showInactive).toHaveBeenCalledOnce();
    expect(window.show).not.toHaveBeenCalled();
    expect(electronState.windows[0].options.type).toBe(windowType);
    expect(electronState.windows[0].options.focusable).toBe(focusable);
  });

  it("keeps the window hidden when its registered surface is not ready", () => {
    const controller = createMainWindowController({
      registerWindowSurface: vi.fn(),
      prepareWindowToShow: vi.fn(() => false),
      onClosed: vi.fn(),
    });

    const window = controller.create();
    window.emit("ready-to-show");

    expect(window.showInactive).not.toHaveBeenCalled();
    expect(window.show).not.toHaveBeenCalled();
  });
});

describe("main window work-area clamping", () => {
  beforeEach(() => {
    electronState.windows = [];
    electronState.displayWorkArea = { x: 0, y: 0, width: 1280, height: 800 };
    electronState.cursorDisplayWorkArea = { x: 0, y: 0, width: 1280, height: 800 };
    electronState.screenListeners = [];
  });

  function createController() {
    return createMainWindowController({
      registerWindowSurface: vi.fn(),
      prepareWindowToShow: vi.fn(() => true),
      onClosed: vi.fn(),
    });
  }

  it("pulls the bar back above the taskbar when dragged below the work area", () => {
    const controller = createController();
    const window = controller.create();
    window.bounds = { x: 120, y: 780, width: 340, height: 60 };

    window.emit("move");

    expect(window.setPosition).toHaveBeenCalledWith(120, 740, false);
  });

  it("pulls the bar back inside when dragged past the right or top edge", () => {
    const controller = createController();
    const window = controller.create();
    window.bounds = { x: 1200, y: -40, width: 340, height: 60 };

    window.emit("move");

    expect(window.setPosition).toHaveBeenCalledWith(940, 0, false);
  });

  it("leaves an in-bounds move untouched", () => {
    const controller = createController();
    const window = controller.create();
    window.bounds = { x: 120, y: 200, width: 340, height: 60 };

    window.emit("move");

    expect(window.setPosition).not.toHaveBeenCalled();
  });

  it("uses the pointer's display while dragging across monitors", () => {
    const controller = createController();
    const window = controller.create();
    electronState.cursorDisplayWorkArea = { x: 1280, y: 0, width: 640, height: 800 };
    window.bounds = { x: 1100, y: 100, width: 340, height: 60 };

    window.emit("move");

    expect(window.setPosition).toHaveBeenCalledWith(1280, 100, false);
  });

  it("re-clamps when the work area shrinks or a display is removed", () => {
    const controller = createController();
    const window = controller.create();
    window.bounds = { x: 400, y: 600, width: 340, height: 60 };

    // The taskbar grew or a monitor was unplugged: 800 -> 640 tall.
    electronState.displayWorkArea = { x: 0, y: 0, width: 1280, height: 640 };
    for (const { listener } of electronState.screenListeners) listener();

    expect(window.setPosition).toHaveBeenCalledWith(400, 580, false);
  });

  it("stops listening to display changes after the window closes", () => {
    const controller = createController();
    const window = controller.create();
    window.emit("closed");

    expect(electronState.screenListeners).toHaveLength(0);
  });
});
