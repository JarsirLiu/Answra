import path from "node:path";
import {
  applyPetActorDelta,
  PET_SPEECH_HOLD_MS,
  PET_WINDOW_SIZE,
  type PetActorDelta,
  PetChannels,
  type PetLayout,
  type PetScene,
  type PetSpeech,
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
  let speechVisible = false;
  let speechTimer: ReturnType<typeof setTimeout> | undefined;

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
    applyWindowSize();
  }

  /**
   * 显示一段气泡：先按需扩窗，再重置保留计时。main 不解析文本。
   * 布局为 office 时尺寸不变（气泡区为布局资产预留），文本仍照常转发。
   * 窗口未就绪时直接丢弃：气泡是瞬时预览，不补播。
   */
  function setSpeech(speech: PetSpeech): void {
    if (!enabled || !windowRef || windowRef.isDestroyed() || !rendererReady) return;
    if (!speechVisible) {
      speechVisible = true;
      applyWindowSize();
    }
    windowRef.webContents.send(PetChannels.Speech, speech);
    if (speechTimer) clearTimeout(speechTimer);
    speechTimer = setTimeout(() => {
      speechTimer = undefined;
      speechVisible = false;
      applyWindowSize();
    }, PET_SPEECH_HOLD_MS);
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
    if (speechTimer) {
      clearTimeout(speechTimer);
      speechTimer = undefined;
    }
    speechVisible = false;
    const target = windowRef;
    windowRef = undefined;
    rendererReady = false;
    readyToShow = false;
    if (target && !target.isDestroyed()) target.close();
  }

  /**
   * 以角色盒右下角为锚点调整窗口：宽度向左、高度向上扩出气泡区，
   * 角色的屏幕位置不变。位置持久化只存角色盒（`single`）的左上角，避免开关气泡造成漂移。
   *
   * 这里不做工作区回推：贴边时宁可让气泡被屏幕边缘裁掉一部分，也不移动角色；
   * 拖动时仍由 `move` 把窗口拉回工作区。
   */
  function applyWindowSize(): void {
    const target = windowRef;
    if (!target || target.isDestroyed()) return;
    const bounds = target.getBounds();
    const size = petWindowSize(layout, { speech: speechVisible });
    if (bounds.width === size.width && bounds.height === size.height) return;
    const next = {
      x: bounds.x - (size.width - bounds.width),
      y: bounds.y - (size.height - bounds.height),
      ...size,
    };
    target.setBounds(next);
    position = persistablePosition(next);
    schedulePositionPersist();
  }

  /** 持久化锚点始终是 `single`（角色盒）左上角；与当前 layout 的气泡/办公区无关。 */
  function persistablePosition(
    bounds: PetPosition & { width: number; height: number },
  ): PetPosition {
    return {
      x: bounds.x + (bounds.width - PET_WINDOW_SIZE.width),
      y: bounds.y + (bounds.height - PET_WINDOW_SIZE.height),
    };
  }

  function createWindow(): void {
    const size = petWindowSize(layout, { speech: speechVisible });
    const initial = resolveInitialBounds(size);
    position = persistablePosition({ ...initial, ...size });
    const created = new BrowserWindow({
      ...initial,
      ...size,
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
      // 气泡展开时窗口可能为给角色让位而越出工作区，不能按屏幕回推。
      if (!speechVisible) {
        const area = screen.getDisplayMatching(bounds).workArea;
        const clamped = clampWindowBoundsToWorkArea(bounds, area);
        if (bounds.x !== clamped.x || bounds.y !== clamped.y) {
          created.setPosition(clamped.x, clamped.y, false);
        }
      }
      position = persistablePosition(created.getBounds());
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
      if (speechTimer) {
        clearTimeout(speechTimer);
        speechTimer = undefined;
      }
      speechVisible = false;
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

  /**
   * 计算目标窗口的左上角。持久化锚点是角色盒（`single`）的左上角，更大的布局
   * （`office`、气泡态）从该锚点向左上铺开，角色右下角在屏幕上的位置不变。
   */
  function resolveInitialBounds(size: { width: number; height: number }): PetPosition {
    const area = screen.getPrimaryDisplay().workArea;
    const anchorWidth = PET_WINDOW_SIZE.width;
    const anchorHeight = PET_WINDOW_SIZE.height;
    const saved = host.readPosition();
    const anchor = saved ?? {
      x: area.x + area.width - anchorWidth - WORK_AREA_MARGIN,
      y: area.y + area.height - anchorHeight - WORK_AREA_MARGIN,
    };
    const clamped = clampWindowBoundsToWorkArea(
      { x: anchor.x, y: anchor.y, width: anchorWidth, height: anchorHeight },
      area,
    );
    return {
      x: clamped.x - (size.width - anchorWidth),
      y: clamped.y - (size.height - anchorHeight),
    };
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
    setSpeech,
    show,
  };
}
