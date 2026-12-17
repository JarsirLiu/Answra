import { PET_OVERLAY_SIZE, PetChannels, type PetOverlayView } from "@answra/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

type FakeWindow = ReturnType<typeof createWindow>;

const mocks = vi.hoisted(() => ({
  created: undefined as FakeWindow | undefined,
  windowOptions: undefined as Record<string, unknown> | undefined,
  readyListener: undefined as (() => void) | undefined,
}));

vi.mock("electron", () => ({
  app: { isPackaged: true },
  BrowserWindow: vi.fn(function (this: object, options?: Record<string, unknown>) {
    mocks.windowOptions = options;
    return mocks.created ?? this;
  }),
}));

import { createPetOverlayController } from "../src/main/pet/petOverlayController";

function createWindow() {
  let visible = false;
  // 模拟系统给新窗口的默认位置，而不是构造参数里的目标位置。
  let bounds = { x: 80, y: 60, ...PET_OVERLAY_SIZE };
  return {
    close: vi.fn(),
    getBounds: vi.fn(() => bounds),
    hide: vi.fn(() => {
      visible = false;
    }),
    isDestroyed: vi.fn(() => false),
    isVisible: vi.fn(() => visible),
    loadFile: vi.fn(),
    loadURL: vi.fn(),
    on: vi.fn(),
    once: vi.fn((event: string, listener: () => void) => {
      if (event === "ready-to-show") mocks.readyListener = listener;
    }),
    setBounds: vi.fn((next: typeof bounds) => {
      bounds = next;
    }),
    setIgnoreMouseEvents: vi.fn(),
    showInactive: vi.fn(() => {
      visible = true;
    }),
    webContents: {
      send: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
    },
  };
}

function createHost() {
  return {
    registerWindowSurface: vi.fn(),
    prepareWindowToShow: vi.fn(() => true),
  };
}

const view: PetOverlayView = {
  speech: undefined,
  entriesOpen: true,
  contentShiftX: -63,
};

describe("pet overlay window", () => {
  beforeEach(() => {
    mocks.created = createWindow();
    mocks.windowOptions = undefined;
    mocks.readyListener = undefined;
  });

  it("registers the overlay role with a fixed size and only shows after ready", () => {
    const host = createHost();
    const overlay = createPetOverlayController(host);

    overlay.show({ x: 400, y: 300 }, view);

    expect(host.registerWindowSurface).toHaveBeenCalledWith(
      mocks.created,
      expect.objectContaining({ role: "pet-overlay", captureProtection: "stealth-only" }),
    );
    expect(mocks.created?.loadFile).toHaveBeenCalledWith(expect.stringContaining("index.html"), {
      query: { surface: "pet-overlay" },
    });
    // 浮层中心对准角色中心、底边对齐；尺寸恒定，不随内容变化。
    expect(mocks.windowOptions).toMatchObject({
      x: 224,
      y: 176,
      width: PET_OVERLAY_SIZE.width,
      height: PET_OVERLAY_SIZE.height,
      webPreferences: expect.objectContaining({ backgroundThrottling: false }),
    });
    expect(mocks.created?.webContents.send).not.toHaveBeenCalled();
    expect(mocks.created?.showInactive).not.toHaveBeenCalled();

    mocks.readyListener?.();
    overlay.handleReady();
    expect(mocks.created?.webContents.send).toHaveBeenCalledWith(PetChannels.OverlayView, view);
    // 首次显示前必须显式定位到角色附近，不能依赖 BrowserWindow 构造参数。
    expect(mocks.created?.setBounds).toHaveBeenCalledWith({
      x: 224,
      y: 176,
      width: PET_OVERLAY_SIZE.width,
      height: PET_OVERLAY_SIZE.height,
    });
    expect(mocks.created?.setBounds.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.created?.showInactive.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
    expect(mocks.created?.showInactive).toHaveBeenCalledOnce();
  });

  it("repositions, updates and hides without ever resizing", () => {
    const overlay = createPetOverlayController(createHost());
    overlay.show({ x: 400, y: 300 }, view);
    mocks.readyListener?.();
    overlay.handleReady();

    mocks.created?.setBounds.mockClear();
    overlay.position({ x: 400, y: 300 });
    // 同一位置再次同步不改窗口（避免点击宠物展开入口时透明窗口重绘闪一下）。
    expect(mocks.created?.setBounds).not.toHaveBeenCalled();

    overlay.position({ x: 100, y: 50 });
    expect(mocks.created?.setBounds).toHaveBeenCalledWith({
      x: -76,
      y: -74,
      width: PET_OVERLAY_SIZE.width,
      height: PET_OVERLAY_SIZE.height,
    });
    overlay.position({ x: 100, y: 50 });
    expect(mocks.created?.setBounds).toHaveBeenCalledOnce();

    const next: PetOverlayView = { speech: undefined, entriesOpen: false, contentShiftX: 0 };
    overlay.update(next);
    expect(mocks.created?.webContents.send).toHaveBeenLastCalledWith(PetChannels.OverlayView, next);

    overlay.setPassthrough(true);
    expect(mocks.created?.setIgnoreMouseEvents).toHaveBeenCalledWith(true, { forward: true });

    mocks.created?.webContents.send.mockClear();
    overlay.hide();
    expect(mocks.created?.hide).toHaveBeenCalledOnce();
    // 隐藏前把 renderer 清成空视图，下次显示不会先闪出旧内容。
    expect(mocks.created?.webContents.send).toHaveBeenCalledWith(PetChannels.OverlayView, {
      speech: undefined,
      entriesOpen: false,
      contentShiftX: 0,
    });
  });

  it("accepts actions only from its own webContents", () => {
    const overlay = createPetOverlayController(createHost());
    overlay.show({ x: 400, y: 300 }, view);

    expect(overlay.isFromSender({ sender: mocks.created?.webContents } as never)).toBe(true);
    expect(overlay.isFromSender({ sender: "pet-window" } as never)).toBe(false);
  });
});
