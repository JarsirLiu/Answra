/**
 * pet 窗口控制器：窗口生命周期、位置持久化、场景/气泡转发、入口展开状态机与浮层驱动。
 * 文件超过 400 行规模预算，因为这些职责共享同一份窗口内可变状态；暂不按职责拆分——
 * 抽离状态机会把命中/计时/穿透/浮层同步割成互相回调的两半，更难读也更容易漏状态。
 * 待出现第三种窗口形态复用同一状态机时，再按显式端口拆出。理由同时记在架构 Note。
 */
import path from "node:path";
import {
  applyPetActorDelta,
  PET_ENTRY_CLOSE_DELAY_MS,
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
import { clampWindowBoundsKeepingVisibleArea } from "../windowLayout";
import type { WindowSurfaceDescriptor } from "../windowSurfaceRegistry";
import type { PetOverlayPort } from "./petOverlayController";
import type { PetPosition } from "./petStateStore";

const WORK_AREA_MARGIN = 24;
const POSITION_PERSIST_DELAY_MS = 200;
/** 拖拽期间按 16ms 轮询系统光标移动窗口；入口命中仍以 40ms 轮询穿透。 */
const DRAG_POLL_MS = 16;
/** 入口命中靠轮询系统光标，渲染器不上报 hover。 */
const CURSOR_POLL_MS = 40;

/** 角色命中盒相对角色盒左上角的偏移；与 CSS `.pet-hit` 的 112×136 居中一致。 */
const PET_HIT_INSET_X = 8;
const PET_HIT_INSET_Y = 10;
const PET_HIT_WIDTH = 112;
const PET_HIT_HEIGHT = 136;

/**
 * 可拖拽的角色按钮在宠物窗口内的固定矩形，与 `PetWindow.css` 的
 * `.pet-character-button`（96×96，位于 128×156 窗口的 16,42）一致。
 * 桌宠允许部分移出屏幕，但按这块矩形保证至少留下可看见、可点住的拖回入口。
 */
const PET_CHARACTER_BOX = { x: 16, y: 42, width: 96, height: 96 } as const;
/** 拖出屏幕后角色按钮与显示器至少保留 20% 的可见面积（单边最多移出 80%）。 */
const PET_MIN_VISIBLE_RATIO = 0.2;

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
  /** 浮层原生窗口是否已挂载（与内容是否可见无关；挂载后只更新视图，不反复 show/hide）。 */
  let overlayMounted = false;
  let lastPassthroughKey = "";
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let cursorTimer: ReturnType<typeof setInterval> | undefined;
  let dragTimer: ReturnType<typeof setInterval> | undefined;
  let dragOffset: { x: number; y: number } | undefined;
  let pendingBounds: (PetPosition & { width: number; height: number }) | undefined;

  function isFromSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    return event.sender === windowRef?.webContents;
  }

  function clearCloseTimer(): void {
    if (closeTimer === undefined) return;
    clearTimeout(closeTimer);
    closeTimer = undefined;
  }

  function stopDrag(): void {
    if (dragTimer !== undefined) {
      clearInterval(dragTimer);
      dragTimer = undefined;
    }
    dragOffset = undefined;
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
    // 两内容共用一条偏移；气泡（244）宽于入口弧（226），同时可见时按气泡夹取，
    // 较窄的入口弧随同一中心平移仍必然留在工作区内。
    if (speech !== undefined) return petSpeechLayout(anchor.x, area).shiftX;
    if (entriesOpen) return petEntryFanLayout(anchor.x, area).shiftX;
    return 0;
  }

  /**
   * 浮层只做定位与内容投影，绝不动宠物窗口尺寸。
   * 桌面宠物开启期间尽早挂载独立的透明浮层窗口并保持可见：点击入口只更新视图，
   * 不再每次 show/hide 原生窗口，避免透明窗口重建/重绘造成闪烁。
   */
  function syncOverlay(anchorOverride?: PetPosition): void {
    if (!enabled || layout !== "single") {
      if (overlayMounted) {
        host.overlay.hide();
        overlayMounted = false;
      }
      return;
    }
    const anchor = anchorOverride ?? position;
    if (!anchor) return;
    const view: PetOverlayView = { speech, entriesOpen, contentShiftX };
    if (overlayMounted) {
      host.overlay.position(anchor);
      host.overlay.update(view);
      return;
    }
    host.overlay.show(anchor, view);
    overlayMounted = true;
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
    if (open) clearCloseTimer();
    entriesOpen = open;
    contentShiftX = singleContentShiftX(anchor);
    syncOverlay(anchor);
  }

  /** 仅维护命中与穿透：悬浮不再展开入口，点击动作才改变 entriesOpen。 */
  function pollInteraction(): void {
    const target = windowRef;
    if (!target || target.isDestroyed() || layout !== "single") return;
    const anchor = position ?? anchorFromBounds(target.getBounds());
    const region = hitRegion(anchor, screen.getCursorScreenPoint());
    if (region === "pet" || region === "fan") {
      clearCloseTimer();
    } else if (entriesOpen && closeTimer === undefined) {
      closeTimer = setTimeout(() => {
        closeTimer = undefined;
        // 宽限期间窗口可能被挪动；收起时一律按当前锚点重算偏移，避免把浮层拉回旧位置。
        const latest = target.isDestroyed() ? anchor : anchorFromBounds(target.getBounds());
        applyEntriesOpen(false, position ?? latest);
      }, PET_ENTRY_CLOSE_DELAY_MS);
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
      clearCloseTimer();
      stopDrag();
      host.overlay.hide();
      overlayMounted = false;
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

  /** 点击宠物切换入口弧展开；main 是展开状态唯一所有者。 */
  function toggleEntries(): void {
    if (!enabled || layout !== "single") return;
    const target = windowRef;
    const anchor =
      position ??
      (target && !target.isDestroyed() ? anchorFromBounds(target.getBounds()) : undefined);
    if (!anchor) return;
    clearCloseTimer();
    applyEntriesOpen(!entriesOpen, anchor);
  }

  /** Esc 或入口动作后由 main 收口：renderer 不自己改展开状态。 */
  function dismissEntries(): void {
    clearCloseTimer();
    const target = windowRef;
    const anchor =
      position ??
      (target && !target.isDestroyed() ? anchorFromBounds(target.getBounds()) : undefined);
    if (!anchor) return;
    applyEntriesOpen(false, anchor);
  }

  /**
   * 允许桌宠部分移出屏幕，但至少保留角色按钮 20% 的可见面积在显示器内
   * （office 按整窗算），这样既能贴边/半出屏，也能从可见部分按住拖回。
   * 拖动、外部移窗与初始位置共用。
   */
  function clampPetBoundsToDisplay(
    bounds: PetPosition & { width: number; height: number },
  ): PetPosition & { width: number; height: number } {
    const keep =
      layout === "single"
        ? PET_CHARACTER_BOX
        : { x: 0, y: 0, width: bounds.width, height: bounds.height };
    const displayBounds = screen.getDisplayMatching(bounds).bounds;
    return clampWindowBoundsKeepingVisibleArea(bounds, keep, displayBounds, PET_MIN_VISIBLE_RATIO);
  }

  /** 宠物本体可点击后不再用原生 drag 区；拖动期间由 main 按系统光标挪窗。 */
  function moveWindowWithCursor(): void {
    const target = windowRef;
    if (!target || target.isDestroyed() || dragOffset === undefined) return;
    const point = screen.getCursorScreenPoint();
    const bounds = target.getBounds();
    // 先夹再 setPosition：若先发出完全越界坐标再由 move 事件拉回，16ms 拖动轮询会与
    // move 监听每帧互相推拉，窗口与浮层在边缘来回跳，看起来就是贴边持续闪烁。
    const next = clampPetBoundsToDisplay({
      x: point.x - dragOffset.x,
      y: point.y - dragOffset.y,
      width: bounds.width,
      height: bounds.height,
    });
    if (bounds.x === next.x && bounds.y === next.y) return;
    target.setPosition(next.x, next.y, false);
  }

  function setDragging(active: boolean): void {
    if (!active) {
      stopDrag();
      schedulePositionPersist();
      return;
    }
    const target = windowRef;
    if (!enabled || !target || target.isDestroyed() || dragTimer !== undefined) return;
    if (entriesOpen) dismissEntries();
    const point = screen.getCursorScreenPoint();
    const bounds = target.getBounds();
    dragOffset = { x: point.x - bounds.x, y: point.y - bounds.y };
    moveWindowWithCursor();
    dragTimer = setInterval(moveWindowWithCursor, DRAG_POLL_MS);
    (dragTimer as { unref?: () => void }).unref?.();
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
    // 宠物启动即预热透明浮层。首次点击只切换内容，不在用户点击时创建/显示原生窗口。
    syncOverlay();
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
    stopDrag();
    clearCloseTimer();
    flushPositionPersist();
    if (speechTimer) {
      clearTimeout(speechTimer);
      speechTimer = undefined;
    }
    speech = undefined;
    entriesOpen = false;
    contentShiftX = 0;
    overlayMounted = false;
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
      if (
        pendingBounds !== undefined &&
        bounds.x === pendingBounds.x &&
        bounds.y === pendingBounds.y &&
        bounds.width === pendingBounds.width &&
        bounds.height === pendingBounds.height
      ) {
        pendingBounds = undefined;
      }
      // 兜底外部移窗（系统/显示器变化）；拖动本身已在发出位置前夹进合法范围，
      // 合法位置不会再触发 setPosition，避免与拖动轮询形成回推循环。
      const clamped = clampPetBoundsToDisplay(bounds);
      if (bounds.x !== clamped.x || bounds.y !== clamped.y) {
        created.setPosition(clamped.x, clamped.y, false);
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
      stopDrag();
      clearCloseTimer();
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
      overlayMounted = false;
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
    // 已保存位置按所在显示器边界夹取：允许保留原来的半出屏位置，同时防止完全丢失。
    const raw = {
      x: anchor.x - (size.width - anchorWidth),
      y: anchor.y - (size.height - anchorHeight),
      width: size.width,
      height: size.height,
    };
    const clamped = clampPetBoundsToDisplay(raw);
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
    setDragging,
    setScene,
    setSpeech,
    show,
    toggleEntries,
  };
}
