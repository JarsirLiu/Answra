import path from "node:path";
import {
  applyPetActorDelta,
  type PetActorDelta,
  PetChannels,
  type PetLayout,
  type PetScene,
  petWindowSize,
} from "@answra/shared";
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

/**
 * 只持有 pet 窗口的生命周期、尺寸、位置与发送：不认识 actor 语义，也不算 revision。
 * 场景与增量的内容由 `petService` 提供。
 */
export function createPetWindowController(host: PetWindowControllerHost) {
  let windowRef: BrowserWindow | undefined;
  let enabled = false;
  let rendererReady = false;
  let readyToShow = false;
  let layout: PetLayout = "single";
  let position: PetPosition | undefined;
  let lastScene: PetScene | undefined;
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
    if (rendererReady) sendScene();
    showWhenReady();
  }

  function setScene(scene: PetScene): void {
    lastScene = scene;
    if (!windowRef || windowRef.isDestroyed()) return;
    if (rendererReady) sendScene();
    showWhenReady();
  }

  function setActor(delta: PetActorDelta): void {
    if (lastScene !== undefined) lastScene = applyPetActorDelta(lastScene, delta);
    if (!windowRef || windowRef.isDestroyed() || !rendererReady) return;
    windowRef.webContents.send(PetChannels.Actor, delta);
  }

  function setLayout(next: PetLayout): void {
    layout = next;
    applyLayoutBounds();
  }

  function sendScene(): void {
    if (!lastScene || !windowRef || windowRef.isDestroyed()) return;
    windowRef.webContents.send(PetChannels.Scene, lastScene);
  }

  function handleReady(): void {
    rendererReady = true;
    sendScene();
    showWhenReady();
  }

  function showWhenReady(): void {
    if (!enabled || !windowRef || windowRef.isDestroyed()) return;
    if (!rendererReady || !readyToShow || !lastScene) return;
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

  function applyLayoutBounds(): void {
    if (!windowRef || windowRef.isDestroyed()) return;
    const bounds = windowRef.getBounds();
    const size = petWindowSize(layout);
    if (bounds.width === size.width && bounds.height === size.height) return;
    windowRef.setBounds({ x: bounds.x, y: bounds.y, ...size });
    position = { x: bounds.x, y: bounds.y };
    schedulePositionPersist();
  }

  function createWindow(): void {
    const initial = resolveInitialPosition();
    position = initial;
    const created = new BrowserWindow({
      ...initial,
      ...petWindowSize(layout),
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
    const size = petWindowSize(layout);
    const saved = host.readPosition();
    const base = saved ?? {
      x: area.x + area.width - size.width - WORK_AREA_MARGIN,
      y: area.y + area.height - size.height - WORK_AREA_MARGIN,
    };
    const clamped = clampWindowBoundsToWorkArea({ x: base.x, y: base.y, ...size }, area);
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
    sendScene,
    setActor,
    setEnabled,
    setIgnoreMouseEvents,
    setLayout,
    setScene,
    show,
  };
}
