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
  return {
    close: vi.fn(),
    getBounds: vi.fn(() => ({ x: 224, y: 176, ...PET_OVERLAY_SIZE })),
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
    setBounds: vi.fn(),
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
    });
    expect(mocks.created?.webContents.send).not.toHaveBeenCalled();
    expect(mocks.created?.showInactive).not.toHaveBeenCalled();

    mocks.readyListener?.();
    overlay.handleReady();
    expect(mocks.created?.webContents.send).toHaveBeenCalledWith(PetChannels.OverlayView, view);
    expect(mocks.created?.showInactive).toHaveBeenCalledOnce();
  });

  it("repositions, updates and hides without ever resizing", () => {
    const overlay = createPetOverlayController(createHost());
    overlay.show({ x: 400, y: 300 }, view);
    mocks.readyListener?.();
    overlay.handleReady();

    overlay.position({ x: 100, y: 50 });
    expect(mocks.created?.setBounds).toHaveBeenLastCalledWith({
      x: -76,
      y: -74,
      width: PET_OVERLAY_SIZE.width,
      height: PET_OVERLAY_SIZE.height,
    });

    const next: PetOverlayView = { speech: undefined, entriesOpen: false, contentShiftX: 0 };
    overlay.update(next);
    expect(mocks.created?.webContents.send).toHaveBeenLastCalledWith(PetChannels.OverlayView, next);

    overlay.setPassthrough(true);
    expect(mocks.created?.setIgnoreMouseEvents).toHaveBeenCalledWith(true, { forward: true });

    overlay.hide();
    expect(mocks.created?.hide).toHaveBeenCalledOnce();
  });

  it("accepts actions only from its own webContents", () => {
    const overlay = createPetOverlayController(createHost());
    overlay.show({ x: 400, y: 300 }, view);

    expect(overlay.isFromSender({ sender: mocks.created?.webContents } as never)).toBe(true);
    expect(overlay.isFromSender({ sender: "pet-window" } as never)).toBe(false);
  });
});
