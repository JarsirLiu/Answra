import path from "node:path";
import {
  PET_OVERLAY_SIZE,
  PET_WINDOW_SIZE,
  PetChannels,
  type PetOverlayView,
} from "@answra/shared";
import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";
import { app, BrowserWindow } from "electron";
import type { WindowSurfaceDescriptor } from "../windowSurfaceRegistry";
import type { PetPosition } from "./petStateStore";

export interface PetOverlayControllerHost {
  registerWindowSurface: (window: BrowserWindow, descriptor: WindowSurfaceDescriptor) => void;
  prepareWindowToShow: (window: BrowserWindow) => boolean;
}

/** 宠物窗口用来驱动浮层的端口；浮层自己不认识 agent、场景或命中规则。 */
export interface PetOverlayPort {
  hide: () => void;
  isFromSender: (event: IpcMainEvent | IpcMainInvokeEvent) => boolean;
  position: (anchor: PetPosition) => void;
  setPassthrough: (ignore: boolean) => void;
  show: (anchor: PetPosition, view: PetOverlayView) => void;
  update: (view: PetOverlayView) => void;
}

const EMPTY_VIEW: PetOverlayView = { speech: undefined, entriesOpen: false, contentShiftX: 0 };

function sameBounds(
  left: { x: number; y: number; width: number; height: number } | undefined,
  right: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    left !== undefined &&
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

function boundsForAnchor(anchor: PetPosition): PetPosition & { width: number; height: number } {
  return {
    x: anchor.x + PET_WINDOW_SIZE.width / 2 - PET_OVERLAY_SIZE.width / 2,
    y: anchor.y + PET_WINDOW_SIZE.height - PET_OVERLAY_SIZE.height,
    width: PET_OVERLAY_SIZE.width,
    height: PET_OVERLAY_SIZE.height,
  };
}

/**
 * 桌宠独立浮层窗口：只承载气泡与功能入口弧，固定 480×280，只做显隐、平移与内容投影。
 * 宠物窗口不参与这里的任何尺寸变化，因此弹出入口不会让猫重绘或闪动。
 * 宠物开启期间窗口常驻可见（透明且默认穿透），点击入口只 update 内容，不 show/hide。
 */
export function createPetOverlayController(host: PetOverlayControllerHost): PetOverlayPort & {
  close: () => void;
  handleReady: () => void;
} {
  let windowRef: BrowserWindow | undefined;
  let rendererReady = false;
  let readyToShow = false;
  let wantedVisible = false;
  let anchor: PetPosition = { x: 0, y: 0 };
  let view: PetOverlayView = EMPTY_VIEW;
  let appliedBounds: { x: number; y: number; width: number; height: number } | undefined;

  function isFromSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    return event.sender === windowRef?.webContents;
  }

  function positionWindow(): void {
    const target = windowRef;
    if (!target || target.isDestroyed()) return;
    const next = boundsForAnchor(anchor);
    // 透明窗口重复 setBounds 会清掉绘制表面并闪一下；位置未变时不动窗口。
    if (sameBounds(appliedBounds, next)) return;
    appliedBounds = next;
    target.setBounds(next);
  }

  function sendView(): void {
    if (!rendererReady || !windowRef || windowRef.isDestroyed()) return;
    windowRef.webContents.send(PetChannels.OverlayView, view);
  }

  function showIfReady(): void {
    const target = windowRef;
    if (!target || target.isDestroyed() || !wantedVisible) return;
    if (!rendererReady || !readyToShow) return;
    if (target.isVisible()) {
      positionWindow();
      return;
    }
    positionWindow();
    if (host.prepareWindowToShow(target)) target.showInactive();
  }

  function createWindow(): void {
    const initial = boundsForAnchor(anchor);
    const created = new BrowserWindow({
      ...initial,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: false,
      movable: false,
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
        // 隐藏期间仍让 renderer 应用 main 推送的视图，下次显示不会先露出旧帧。
        backgroundThrottling: false,
      },
    });
    windowRef = created;
    // 构造参数里的 x/y 不能当作已生效的窗口位置：首次显示前仍要显式 setBounds，
    // 否则部分平台会停在系统默认位置（点击宠物后入口跑到屏幕中间）。
    appliedBounds = undefined;
    rendererReady = false;
    readyToShow = false;
    host.registerWindowSurface(created, {
      role: "pet-overlay",
      captureProtection: "stealth-only",
      failClosed: true,
    });
    created.setIgnoreMouseEvents(true, { forward: true });
    created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    created.webContents.on("will-navigate", (event) => event.preventDefault());
    created.once("ready-to-show", () => {
      readyToShow = true;
      showIfReady();
    });
    created.on("closed", () => {
      if (windowRef !== created) return;
      windowRef = undefined;
      appliedBounds = undefined;
      rendererReady = false;
      readyToShow = false;
    });
    created.webContents.on("render-process-gone", (_event, details) =>
      console.error("[pet-overlay] renderer gone", details),
    );
    if (app.isPackaged) {
      void created.loadFile(path.join(__dirname, "../../dist/index.html"), {
        query: { surface: "pet-overlay" },
      });
    } else {
      void created.loadURL("http://127.0.0.1:5180/?surface=pet-overlay");
    }
  }

  return {
    close(): void {
      wantedVisible = false;
      appliedBounds = undefined;
      const target = windowRef;
      windowRef = undefined;
      rendererReady = false;
      readyToShow = false;
      if (target && !target.isDestroyed()) target.close();
    },
    handleReady(): void {
      rendererReady = true;
      sendView();
      showIfReady();
    },
    hide(): void {
      // 仅用于关闭/暂停/切换办公室等生命周期；普通入口、气泡收起只 update 空视图。
      wantedVisible = false;
      view = EMPTY_VIEW;
      sendView();
      const target = windowRef;
      if (target && !target.isDestroyed() && target.isVisible()) target.hide();
    },
    isFromSender,
    position(next: PetPosition): void {
      anchor = next;
      if (wantedVisible) positionWindow();
    },
    setPassthrough(ignore: boolean): void {
      const target = windowRef;
      if (!target || target.isDestroyed()) return;
      target.setIgnoreMouseEvents(ignore, { forward: true });
    },
    show(next: PetPosition, nextView: PetOverlayView): void {
      anchor = next;
      view = nextView;
      wantedVisible = true;
      if (!windowRef || windowRef.isDestroyed()) createWindow();
      sendView();
      showIfReady();
    },
    update(nextView: PetOverlayView): void {
      view = nextView;
      sendView();
    },
  };
}
