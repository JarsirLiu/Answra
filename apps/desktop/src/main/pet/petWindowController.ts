import path from "node:path";
import { PET_WINDOW_SIZE, PetChannels, type PetView, type PetWindowState } from "@answra/shared";
import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";
import { app, BrowserWindow, screen } from "electron";
import { clampWindowBoundsToWorkArea } from "../windowLayout";
import type { WindowSurfaceDescriptor } from "../windowSurfaceRegistry";
import type { PetPosition } from "./petStateStore";

const WORK_AREA_MARGIN = 24;
const POSITION_PERSIST_DELAY_MS = 200;

export interface PetWindowControllerHost {
  registerWindowSurface: (window: BrowserWindow, descriptor: WindowSurfaceDescriptor) => void;
  prepareWindowToShow: (window: BrowserWindow) => boolean;
  readPosition: () => PetPosition | undefined;
  writePosition: (position: PetPosition) => void;
  log?: (message: string, details?: unknown) => void;
}

/** Owns the transparent, non-activating pet window and its native position lifecycle. */
export function createPetWindowController(host: PetWindowControllerHost) {
  let windowRef: BrowserWindow | undefined;
  let enabled = false;
  let rendererReady = false;
  let readyToShow = false;
  let position: PetPosition | undefined;
  let lastView: PetView | undefined;
  let positionPersistTimer: ReturnType<typeof setTimeout> | undefined;

  function isFromSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    return event.sender === windowRef?.webContents;
  }

  function setEnabled(next: boolean): void {
    enabled = next;
    if (!next) {
      close();
      return;
    }
    show();
  }

  function show(): void {
    if (!enabled) return;
    if (!windowRef || windowRef.isDestroyed()) {
      createWindow();
      return;
    }
    if (rendererReady) sendState();
    showWhenReady();
  }

  function setView(view: PetView): void {
    lastView = view;
    if (!windowRef || windowRef.isDestroyed()) return;
    if (rendererReady) sendState();
    showWhenReady();
  }

  function sendState(): void {
    if (!lastView || !windowRef || windowRef.isDestroyed()) return;
    const state: PetWindowState = { view: lastView };
    windowRef.webContents.send(PetChannels.State, state);
  }

  function handleReady(): void {
    rendererReady = true;
    sendState();
    showWhenReady();
  }

  function showWhenReady(): void {
    if (!enabled || !windowRef || windowRef.isDestroyed()) return;
    if (!rendererReady || !readyToShow || !lastView) return;
    if (windowRef.isVisible()) return;
    if (host.prepareWindowToShow(windowRef)) windowRef.showInactive();
  }

  function setIgnoreMouseEvents(ignore: boolean): void {
    if (!windowRef || windowRef.isDestroyed()) return;
    windowRef.setIgnoreMouseEvents(ignore, { forward: true });
  }

  function hideForCapture(): boolean {
    if (!windowRef || windowRef.isDestroyed() || !windowRef.isVisible()) return false;
    windowRef.hide();
    return true;
  }

  function restoreAfterCapture(wasVisible: boolean): void {
    if (!wasVisible || !enabled) return;
    showWhenReady();
  }

  function close(): void {
    flushPositionPersist();
    const target = windowRef;
    windowRef = undefined;
    rendererReady = false;
    readyToShow = false;
    if (target && !target.isDestroyed()) target.close();
  }

  function createWindow(): void {
    const initial = resolveInitialPosition();
    position = initial;
    const created = new BrowserWindow({
      ...initial,
      ...PET_WINDOW_SIZE,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      // 与主悬浮条一致：Windows 上创建即非激活，registry 负责后续重assert。
      ...(process.platform === "win32" ? { focusable: false } : {}),
      webPreferences: {
        preload: path.join(__dirname, "../preload/index.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    windowRef = created;
    host.registerWindowSurface(created, {
      role: "pet",
      captureProtection: "stealth-only",
      failClosed: true,
    });
    rendererReady = false;
    readyToShow = false;
    created.setSkipTaskbar(true);
    created.setIgnoreMouseEvents(true, { forward: true });
    created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    created.webContents.on("will-navigate", (event) => event.preventDefault());
    created.on("move", () => {
      if (created.isDestroyed()) return;
      const bounds = created.getBounds();
      const area = screen.getDisplayMatching(bounds).workArea;
      const clamped = clampWindowBoundsToWorkArea(bounds, area);
      if (bounds.x !== clamped.x || bounds.y !== clamped.y) {
        created.setPosition(clamped.x, clamped.y, false);
      }
      position = { x: clamped.x, y: clamped.y };
      schedulePositionPersist();
    });
    created.once("ready-to-show", () => {
      readyToShow = true;
      showWhenReady();
    });
    created.on("closed", () => {
      if (windowRef !== created) return;
      windowRef = undefined;
      rendererReady = false;
      readyToShow = false;
      flushPositionPersist();
    });
    created.webContents.on("render-process-gone", (_event, details) =>
      console.error("[pet] renderer gone", details),
    );
    if (app.isPackaged) {
      void created.loadFile(path.join(__dirname, "../../dist/index.html"), {
        query: { surface: "pet" },
      });
    } else {
      void created.loadURL("http://127.0.0.1:5180/?surface=pet");
    }
  }

  function resolveInitialPosition(): PetPosition {
    const area = screen.getPrimaryDisplay().workArea;
    const saved = host.readPosition();
    const base = saved ?? {
      x: area.x + area.width - PET_WINDOW_SIZE.width - WORK_AREA_MARGIN,
      y: area.y + area.height - PET_WINDOW_SIZE.height - WORK_AREA_MARGIN,
    };
    const clamped = clampWindowBoundsToWorkArea({ x: base.x, y: base.y, ...PET_WINDOW_SIZE }, area);
    return { x: clamped.x, y: clamped.y };
  }

  function schedulePositionPersist(): void {
    if (positionPersistTimer) clearTimeout(positionPersistTimer);
    positionPersistTimer = setTimeout(() => {
      positionPersistTimer = undefined;
      if (position) host.writePosition(position);
    }, POSITION_PERSIST_DELAY_MS);
  }

  function flushPositionPersist(): void {
    if (positionPersistTimer) {
      clearTimeout(positionPersistTimer);
      positionPersistTimer = undefined;
    }
    if (position) host.writePosition(position);
  }

  return {
    close,
    getWindow: () => windowRef,
    handleReady,
    hideForCapture,
    isFromSender,
    restoreAfterCapture,
    sendState,
    setEnabled,
    setIgnoreMouseEvents,
    setView,
    show,
  };
}
