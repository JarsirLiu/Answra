/**
 * pet 窗口控制器：窗口生命周期、位置持久化、场景/气泡转发、悬浮展开状态机与浮层驱动。
 * 文件超过 400 行规模预算，因为这些职责共享同一份窗口内可变状态；暂不按职责拆分——
 * 抽离状态机会把命中/计时/穿透/浮层同步割成互相回调的两半，更难读也更容易漏状态。
 * 待出现第三种窗口形态复用同一状态机时，再按显式端口拆出。理由同时记在架构 Note。
 */
import path from "node:path";
import {
  applyPetActorDelta,
  PET_ENTRY_CLOSE_DELAY_MS,
  PET_ENTRY_OPEN_DELAY_MS,
  PET_SPEECH_HOLD_MS,
  PET_WINDOW_SIZE,
  type PetActorDelta,
  PetChannels,
  type PetLayout,
  type PetOverlayView,
  type PetScene,
  type PetSpeech,
  petEntryFanHitRect,
  petEntryFanLayout,
  petSpeechLayout,
  petWindowSize,
} from "@answra/shared";
import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";
import { app, BrowserWindow, screen } from "electron";
import { clampWindowBoundsToWorkArea } from "../windowLayout";
import type { WindowSurfaceDescriptor } from "../windowSurfaceRegistry";
import type { PetOverlayPort } from "./petOverlayController";
import type { PetPosition } from "./petStateStore";

const WORK_AREA_MARGIN = 24;
const POSITION_PERSIST_DELAY_MS = 200;
/** 拖拽区不派发 pointermove：main 以 40ms 轮询系统光标做悬浮命中。 */
const CURSOR_POLL_MS = 40;
/** 窗口移动结束后短暂静默，避免拖动途中触发悬浮展开。 */
const CURSOR_MOVE_GRACE_MS = 150;

/** 角色命中盒相对角色盒左上角的偏移；与 CSS `.pet-hit` 的 112×136 居中一致。 */
const PET_HIT_INSET_X = 8;
const PET_HIT_INSET_Y = 10;
const PET_HIT_WIDTH = 112;
const PET_HIT_HEIGHT = 136;

export interface PetWindowControllerHost {
  registerWindowSurface: (window: BrowserWindow, descriptor: WindowSurfaceDescriptor) => void;
  prepareWindowToShow: (window: BrowserWindow) => boolean;
  readPosition: () => PetPosition | undefined;
  writePosition: (position: PetPosition) => void;
  /** 独立浮层端口：宠物窗口只驱动它，不把自己的尺寸交给气泡/入口。 */
  overlay: PetOverlayPort;
}

type HitRegion = "pet" | "fan" | "none";

/**
 * 只持有 pet 窗口的生命周期、尺寸、位置与发送：不认识 actor 语义，也不算 revision。
 * `single` 窗口尺寸恒为 128×156，气泡与入口都交给独立浮层，因此展开时宠物零重绘。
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
  let speech: PetSpeech | undefined;
  let speechTimer: ReturnType<typeof setTimeout> | undefined;
  let entriesOpen = false;
  /** 气泡/入口弧相对角色中心的水平偏移；只作用于浮层内容。 */
  let contentShiftX = 0;
  let overlayVisible = false;
  let lastPassthroughKey = "";
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let cursorTimer: ReturnType<typeof setInterval> | undefined;
  let lastWindowMoveAt = Number.NEGATIVE_INFINITY;
  let pendingBounds: (PetPosition & { width: number; height: number }) | undefined;

  function isFromSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    return event.sender === windowRef?.webContents;
  }

  function clearOpenTimer(): void {
    if (openTimer === undefined) return;
    clearTimeout(openTimer);
    openTimer = undefined;
  }

  function clearCloseTimer(): void {
    if (closeTimer === undefined) return;
    clearTimeout(closeTimer);
    closeTimer = undefined;
  }

  function stopCursorPolling(): void {
    if (cursorTimer !== undefined) {
      clearInterval(cursorTimer);
      cursorTimer = undefined;
    }
  }

  function setIgnoreMouseEvents(ignore: boolean): void {
    if (!windowRef || windowRef.isDestroyed()) return;
    windowRef.setIgnoreMouseEvents(ignore, { forward: true });
  }

  /** 单个窗口的鼠标接收权：展开时入口优先，其余时候宠物优先，都不在则全穿透。 */
  function syncPassthrough(region: HitRegion): void {
    const petFocus = region === "pet";
    const overlayFocus = entriesOpen && region === "fan";
    const key = `${petFocus}:${overlayFocus}`;
    if (key === lastPassthroughKey) return;
    lastPassthroughKey = key;
    setIgnoreMouseEvents(!petFocus);
    host.overlay.setPassthrough(!overlayFocus);
  }

  function singleContentShiftX(anchor: PetPosition): number {
    if (layout !== "single") return 0;
    const area = workAreaForAnchor(anchor);
    if (entriesOpen) return petEntryFanLayout(anchor.x, area).shiftX;
    if (speech !== undefined) return petSpeechLayout(anchor.x, area).shiftX;
    return 0;
  }

  /** 浮层只做显隐/定位/内容投影，绝不动宠物窗口尺寸。 */
  function syncOverlay(anchorOverride?: PetPosition): void {
    if (!enabled || layout !== "single") {
      if (overlayVisible) {
        host.overlay.hide();
        overlayVisible = false;
      }
      return;
    }
    const anchor = anchorOverride ?? position;
    if (!anchor) return;
    if (!entriesOpen && speech === undefined) {
      if (overlayVisible) {
        host.overlay.hide();
        overlayVisible = false;
      }
      return;
    }
    const view: PetOverlayView = { speech, entriesOpen, contentShiftX };
    if (overlayVisible) {
      host.overlay.position(anchor);
      host.overlay.update(view);
      return;
    }
    host.overlay.show(anchor, view);
    overlayVisible = true;
  }

  function hitRegion(anchor: PetPosition, point: { x: number; y: number }): HitRegion {
    if (entriesOpen) {
      const rect = petEntryFanHitRect(anchor.x, anchor.y, contentShiftX);
      if (
        point.x >= rect.x &&
        point.x <= rect.x + rect.width &&
        point.y >= rect.y &&
        point.y <= rect.y + rect.height
      ) {
        return "fan";
      }
    }
    if (
      point.x >= anchor.x + PET_HIT_INSET_X &&
      point.x <= anchor.x + PET_HIT_INSET_X + PET_HIT_WIDTH &&
      point.y >= anchor.y + PET_HIT_INSET_Y &&
      point.y <= anchor.y + PET_HIT_INSET_Y + PET_HIT_HEIGHT
    ) {
      return "pet";
    }
    return "none";
  }

  function applyEntriesOpen(open: boolean, anchor: PetPosition): void {
    if (entriesOpen === open) return;
    entriesOpen = open;
    contentShiftX = singleContentShiftX(anchor);
    syncOverlay(anchor);
  }

  /** 替代旧的「推光标给 renderer」：main 自己命中、计时、切穿透与驱动浮层。 */
  function pollInteraction(): void {
    const target = windowRef;
    if (!target || target.isDestroyed() || layout !== "single") return;
    if (Date.now() - lastWindowMoveAt < CURSOR_MOVE_GRACE_MS) {
      clearOpenTimer();
      return;
    }
    const anchor = position ?? anchorFromBounds(target.getBounds());
    const region = hitRegion(anchor, screen.getCursorScreenPoint());
    if (region === "pet" || region === "fan") {
      clearCloseTimer();
      if (!entriesOpen && openTimer === undefined) {
        openTimer = setTimeout(() => {
          openTimer = undefined;
          applyEntriesOpen(true, anchor);
        }, PET_ENTRY_OPEN_DELAY_MS);
      }
    } else {
      clearOpenTimer();
      if (entriesOpen && closeTimer === undefined) {
        closeTimer = setTimeout(() => {
          closeTimer = undefined;
          applyEntriesOpen(false, anchor);
        }, PET_ENTRY_CLOSE_DELAY_MS);
      }
    }
    syncPassthrough(region);
  }

  /** 只在 single 且渲染器就绪时轮询；办公室整窗可交互，不需要命中检测。 */
  function syncCursorPolling(): void {
    const target = windowRef;
    const active =
      enabled &&
      rendererReady &&
      layout === "single" &&
      target !== undefined &&
      !target.isDestroyed();
    if (!active) {
      stopCursorPolling();
      return;
    }
    if (cursorTimer !== undefined) return;
    cursorTimer = setInterval(pollInteraction, CURSOR_POLL_MS);
    (cursorTimer as { unref?: () => void }).unref?.();
  }

  function setEnabled(next: boolean): void {
    enabled = next;
    if (!next) {
      close();
      return;
    }
    show();
    syncCursorPolling();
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
    if (layout !== "single") {
      entriesOpen = false;
      contentShiftX = 0;
      clearOpenTimer();
      clearCloseTimer();
      host.overlay.hide();
      overlayVisible = false;
    }
    applyWindowSize();
    syncCursorPolling();
  }

  /**
   * 气泡走独立浮层：main 只记录当前文本并同步浮层，宠物窗口尺寸恒定不变。
   */
  function setSpeech(next: PetSpeech): void {
    if (!enabled || !windowRef || windowRef.isDestroyed()) return;
    // office 的气泡在办公室里由宠物窗口自己画；single 的气泡只走浮层。
    if (rendererReady && layout === "office") {
      windowRef.webContents.send(PetChannels.Speech, next);
    }
    speech = next;
    if (position) contentShiftX = singleContentShiftX(position);
    syncOverlay();
    if (speechTimer) clearTimeout(speechTimer);
    speechTimer = setTimeout(() => {
      speechTimer = undefined;
      speech = undefined;
      if (position) contentShiftX = singleContentShiftX(position);
      syncOverlay();
    }, PET_SPEECH_HOLD_MS);
  }

  /** Esc 或入口动作后由 main 收口：renderer 不自己改展开状态。 */
  function dismissEntries(): void {
    clearOpenTimer();
    clearCloseTimer();
    const target = windowRef;
    const anchor =
      position ??
      (target && !target.isDestroyed() ? anchorFromBounds(target.getBounds()) : undefined);
    if (!anchor) return;
    applyEntriesOpen(false, anchor);
  }

  function sendScene(): void {
    if (!lastScene || !windowRef || windowRef.isDestroyed()) return;
    windowRef.webContents.send(PetChannels.Scene, lastScene);
  }

  function handleReady(): void {
    rendererReady = true;
    sendScene();
    syncCursorPolling();
    showWhenReady();
  }

  function showWhenReady(): void {
    if (!enabled || !windowRef || windowRef.isDestroyed()) return;
    if (!rendererReady || !readyToShow || !lastScene) return;
    if (windowRef.isVisible()) return;
    if (host.prepareWindowToShow(windowRef)) windowRef.showInactive();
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
    stopCursorPolling();
    clearOpenTimer();
    clearCloseTimer();
    flushPositionPersist();
    if (speechTimer) {
      clearTimeout(speechTimer);
      speechTimer = undefined;
    }
    speech = undefined;
    entriesOpen = false;
    contentShiftX = 0;
    overlayVisible = false;
    lastPassthroughKey = "";
    host.overlay.hide();
    pendingBounds = undefined;
    const target = windowRef;
    windowRef = undefined;
    rendererReady = false;
    readyToShow = false;
    if (target && !target.isDestroyed()) target.close();
  }

  /**
   * `single` 的窗口恒为 128×156，锚点就是左上角；`office` 从锚点向左上铺开，
   * 锚点可由窗口右下角还原。
   */
  function anchorFromBounds(bounds: PetPosition & { width: number; height: number }): PetPosition {
    return {
      x:
        layout === "office"
          ? bounds.x + (bounds.width - PET_WINDOW_SIZE.width)
          : bounds.x + bounds.width / 2 - PET_WINDOW_SIZE.width / 2,
      y: bounds.y + (bounds.height - PET_WINDOW_SIZE.height),
    };
  }

  function workAreaForAnchor(anchor: PetPosition) {
    return screen.getDisplayMatching({
      x: anchor.x,
      y: anchor.y,
      width: PET_WINDOW_SIZE.width,
      height: PET_WINDOW_SIZE.height,
    }).workArea;
  }

  function boundsForAnchor(
    anchor: PetPosition,
    size: { width: number; height: number },
  ): PetPosition {
    const y = anchor.y - (size.height - PET_WINDOW_SIZE.height);
    if (layout === "office") {
      return { x: anchor.x - (size.width - PET_WINDOW_SIZE.width), y };
    }
    return { x: anchor.x + PET_WINDOW_SIZE.width / 2 - size.width / 2, y };
  }

  /** 只按布局算尺寸：`single` 不再随气泡/入口变化，`office` 仍整窗切换。 */
  function applyWindowSize(): void {
    const target = windowRef;
    if (!target || target.isDestroyed()) return;
    const bounds = target.getBounds();
    const anchor = position ?? anchorFromBounds(bounds);
    const size = petWindowSize(layout);
    const next = { ...boundsForAnchor(anchor, size), ...size };
    const boundsChanged =
      bounds.x !== next.x ||
      bounds.y !== next.y ||
      bounds.width !== next.width ||
      bounds.height !== next.height;
    position = anchor;
    if (boundsChanged) {
      pendingBounds = next;
      target.setBounds(next);
      schedulePositionPersist();
    }
    syncOverlay(anchor);
  }

  function createWindow(): void {
    const size = petWindowSize(layout);
    const initial = resolveInitialBounds(size);
    position = anchorFromBounds({ ...initial, ...size });
    pendingBounds = { ...initial, ...size };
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
      const matchesProgrammatic =
        pendingBounds !== undefined &&
        bounds.x === pendingBounds.x &&
        bounds.y === pendingBounds.y &&
        bounds.width === pendingBounds.width &&
        bounds.height === pendingBounds.height;
      if (matchesProgrammatic) {
        pendingBounds = undefined;
      } else {
        lastWindowMoveAt = Date.now();
      }
      if (!speechVisible() && !entriesOpen) {
        const area = screen.getDisplayMatching(bounds).workArea;
        const clamped = clampWindowBoundsToWorkArea(bounds, area);
        if (bounds.x !== clamped.x || bounds.y !== clamped.y) {
          created.setPosition(clamped.x, clamped.y, false);
        }
      }
      position = anchorFromBounds(created.getBounds());
      host.overlay.position(position);
      syncOverlay(position);
      schedulePositionPersist();
    });
    created.once("ready-to-show", () => {
      readyToShow = true;
      showWhenReady();
    });
    created.on("closed", () => {
      if (windowRef !== created) return;
      stopCursorPolling();
      windowRef = undefined;
      rendererReady = false;
      readyToShow = false;
      pendingBounds = undefined;
      if (speechTimer) {
        clearTimeout(speechTimer);
        speechTimer = undefined;
      }
      speech = undefined;
      entriesOpen = false;
      contentShiftX = 0;
      overlayVisible = false;
      host.overlay.hide();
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

  function speechVisible(): boolean {
    return speech !== undefined;
  }

  /**
   * 计算目标窗口左上角。持久化锚点是角色盒左上角；`office` 从锚点向左上铺开。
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
    dismissEntries,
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
