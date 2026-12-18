import type { ComputerGuideState } from "@answra/shared/schema";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockState, mockScreen, mockActivity } = vi.hoisted(() => ({
  mockState: {
    windows: [] as Array<{
      visible: boolean;
      destroyed: boolean;
      loaded: boolean;
      bounds: unknown;
      webContents: { sent: unknown[][] };
    }>,
  },
  mockActivity: {
    callback: undefined as (() => void) | undefined,
    dispose: vi.fn(() => true),
  },
  mockScreen: {
    getAllDisplays: () => [{ id: 10, bounds: { x: 0, y: 0, width: 1280, height: 720 } }],
  },
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  class MockWebContents extends EventEmitter {
    readonly sent: unknown[][] = [];
    setWindowOpenHandler(): void {}
    send(...values: unknown[]): void {
      this.sent.push(values);
    }
  }
  class MockBrowserWindow extends EventEmitter {
    readonly webContents = new MockWebContents();
    visible = false;
    destroyed = false;
    loaded = false;
    bounds: unknown;

    constructor(_options: unknown) {
      super();
      mockState.windows.push(this);
    }

    setIgnoreMouseEvents(): void {}
    setBounds(bounds: unknown): void {
      this.bounds = bounds;
    }
    loadURL(): Promise<void> {
      this.loaded = true;
      return Promise.resolve();
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    isVisible(): boolean {
      return this.visible;
    }
    showInactive(): void {
      this.visible = true;
    }
    hide(): void {
      this.visible = false;
    }
    close(): void {
      this.destroyed = true;
      this.emit("closed");
    }
  }
  return { app: { isPackaged: false }, BrowserWindow: MockBrowserWindow, screen: mockScreen };
});

vi.mock("../../src/main/computer/platform/windows/userActivityMonitor", () => ({
  createWindowsUserActivityMonitor: (onActivity: () => void) => {
    mockActivity.callback = onActivity;
    return { active: true, dispose: mockActivity.dispose };
  },
}));

import { ComputerGuideChannels } from "@answra/shared/channels";
import { createComputerOverlay } from "../../src/main/computer/computerOverlay";

const scene: ComputerGuideState = {
  displayId: "display-1",
  ttlMs: 1_000,
  elements: [{ kind: "circle", x: 500, y: 500, radius: 40 }],
};

describe("computer guide overlay lifecycle", () => {
  beforeEach(() => {
    mockState.windows.length = 0;
    mockActivity.callback = undefined;
    mockActivity.dispose.mockClear();
    vi.useRealTimers();
  });

  it("creates the window only for a guide scene and hides it when user activity clears the scene", async () => {
    const overlay = createComputerOverlay({
      registerWindowSurface: vi.fn(),
      prepareCaptureProtection: vi.fn(() => true),
      prepareWindowToShow: vi.fn(() => true),
    });
    const result = await overlay.show(scene, {
      nativeId: "10",
      isPrimary: true,
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
      scaleFactor: 1,
    });
    expect(result).toBe(true);
    expect(mockState.windows).toHaveLength(1);
    const window = mockState.windows[0];
    expect(window?.visible).toBe(true);
    expect(window?.bounds).toEqual({ x: 0, y: 0, width: 1280, height: 720 });
    expect(window?.webContents.sent).toContainEqual([ComputerGuideChannels.SceneChanged, scene]);

    mockActivity.callback?.();

    expect(window?.visible).toBe(false);
    expect(window?.webContents.sent).toContainEqual([ComputerGuideChannels.SceneChanged, null]);
    expect(mockActivity.dispose).toHaveBeenCalledOnce();
    overlay.dispose();
  });

  it("clears the scene when its bounded lifetime expires", async () => {
    vi.useFakeTimers();
    const overlay = createComputerOverlay({
      registerWindowSurface: vi.fn(),
      prepareCaptureProtection: vi.fn(() => true),
      prepareWindowToShow: vi.fn(() => true),
    });
    await overlay.show(scene, {
      nativeId: "10",
      isPrimary: true,
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
      scaleFactor: 1,
    });
    const window = mockState.windows[0];

    await vi.advanceTimersByTimeAsync(scene.ttlMs);

    expect(window?.visible).toBe(false);
    expect(window?.webContents.sent).toContainEqual([ComputerGuideChannels.SceneChanged, null]);
    overlay.dispose();
  });

  it("does not show a scene when the window policy rejects showing it", async () => {
    const overlay = createComputerOverlay({
      registerWindowSurface: vi.fn(),
      prepareCaptureProtection: vi.fn(() => true),
      prepareWindowToShow: vi.fn(() => false),
    });
    const result = await overlay.show(scene, {
      nativeId: "10",
      isPrimary: true,
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
      scaleFactor: 1,
    });

    expect(result).toBe(false);
    expect(mockState.windows[0]?.visible).toBe(false);
    expect(mockState.windows[0]?.webContents.sent).not.toContainEqual([
      ComputerGuideChannels.SceneChanged,
      scene,
    ]);
    overlay.dispose();
  });
});
