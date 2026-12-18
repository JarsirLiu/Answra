/** 按需显示 ComputerGuide 标注的透明窗口。它不接收输入，也不参与桌面操控执行。 */

import path from "node:path";
import { ComputerGuideChannels } from "@answra/shared/channels";
import type { ComputerGuideState } from "@answra/shared/schema";
import { app, BrowserWindow, screen } from "electron";
import type { WindowSurfaceDescriptor } from "../windowSurfaceRegistry";
import {
  createWindowsUserActivityMonitor,
  type WindowsUserActivityMonitor,
} from "./platform/windows/userActivityMonitor";
import type { PlatformDisplay } from "./ports/computerPlatformAdapter";

export interface ComputerOverlayOptions {
  readonly registerWindowSurface: (
    window: BrowserWindow,
    descriptor: WindowSurfaceDescriptor,
  ) => void;
  readonly prepareCaptureProtection: (window: BrowserWindow) => boolean;
  readonly prepareWindowToShow: (window: BrowserWindow) => boolean;
}

const descriptor: WindowSurfaceDescriptor = {
  role: "computer-overlay",
  captureProtection: "always",
  failClosed: true,
};

export function createComputerOverlay(options: ComputerOverlayOptions) {
  let windowRef: BrowserWindow | undefined;
  let clearTimer: ReturnType<typeof setTimeout> | undefined;
  let loadPromise: Promise<void> | undefined;
  let sceneGeneration = 0;
  let userActivityMonitor: WindowsUserActivityMonitor | undefined;

  function ensureWindow(): BrowserWindow {
    if (windowRef && !windowRef.isDestroyed()) return windowRef;
    const window = new BrowserWindow({
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      webPreferences: {
        preload: path.join(__dirname, "../preload/computerGuide.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    try {
      options.registerWindowSurface(window, descriptor);
      window.setIgnoreMouseEvents(true, { forward: true });
    } catch (error) {
      window.close();
      throw error;
    }
    windowRef = window;
    window.once("closed", () => {
      clear();
      if (windowRef === window) windowRef = undefined;
      loadPromise = undefined;
    });
    loadPromise = (
      app.isPackaged
        ? window.loadFile(path.join(__dirname, "../../dist/index.html"), {
            query: { surface: "computer-guide" },
          })
        : window.loadURL("http://127.0.0.1:5180/?surface=computer-guide")
    ).then(() => undefined);
    return window;
  }

  async function show(state: ComputerGuideState, targetDisplay: PlatformDisplay): Promise<boolean> {
    if (state.elements.length === 0) {
      clear();
      return true;
    }
    const display = screen
      .getAllDisplays()
      .find((candidate) => String(candidate.id) === targetDisplay.nativeId);
    if (!display) return false;
    let window: BrowserWindow;
    try {
      window = ensureWindow();
    } catch (error) {
      console.error("[computer-overlay] could not create guide window", error);
      return false;
    }
    try {
      if (!options.prepareCaptureProtection(window)) {
        clear();
        return false;
      }
      if (userActivityMonitor && !userActivityMonitor.active) {
        if (!userActivityMonitor.dispose()) return false;
        userActivityMonitor = undefined;
      }
      userActivityMonitor ??= createWindowsUserActivityMonitor(clear);
    } catch (error) {
      console.warn("[computer-overlay] 无法监听用户操作", error);
      clear();
      return false;
    }
    const generation = ++sceneGeneration;
    if (clearTimer) clearTimeout(clearTimer);
    try {
      window.setBounds(display.bounds);
      await loadPromise;
      if (generation !== sceneGeneration || window.isDestroyed()) return false;
      if (!options.prepareWindowToShow(window)) {
        clear();
        return false;
      }
      window.webContents.send(ComputerGuideChannels.SceneChanged, state);
      if (!window.isVisible()) window.showInactive();
      clearTimer = setTimeout(clear, state.ttlMs);
      return true;
    } catch (error) {
      console.error("[computer-overlay] could not prepare guide window", error);
      clear();
      if (!window.isDestroyed()) window.close();
      return false;
    }
  }

  function clear(): void {
    sceneGeneration += 1;
    if (clearTimer) clearTimeout(clearTimer);
    clearTimer = undefined;
    if (userActivityMonitor) {
      if (userActivityMonitor.dispose()) userActivityMonitor = undefined;
    }
    if (windowRef && !windowRef.isDestroyed()) {
      try {
        windowRef.webContents.send(ComputerGuideChannels.SceneChanged, null);
      } catch (error) {
        console.warn("[computer-overlay] could not clear renderer scene", error);
      }
      windowRef.hide();
    }
  }

  return {
    show,
    clear,
    dispose: () => {
      clear();
      if (windowRef && !windowRef.isDestroyed()) windowRef.close();
      windowRef = undefined;
    },
  };
}
