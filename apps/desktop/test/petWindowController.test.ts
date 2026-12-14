import { PetChannels } from "@answra/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

type FakeWindow = ReturnType<typeof createWindow>;

const mocks = vi.hoisted(() => ({
  created: undefined as FakeWindow | undefined,
  primaryWorkArea: { x: 0, y: 0, width: 800, height: 600 },
  displayWorkArea: { x: 0, y: 0, width: 800, height: 600 },
  moveListener: undefined as (() => void) | undefined,
  readyListener: undefined as (() => void) | undefined,
  closedListener: undefined as (() => void) | undefined,
}));

vi.mock("electron", () => ({
  app: { isPackaged: true },
  BrowserWindow: vi.fn(function (this: object) {
    return mocks.created ?? this;
  }),
  screen: {
    getPrimaryDisplay: vi.fn(() => ({ workArea: mocks.primaryWorkArea })),
    getDisplayMatching: vi.fn(() => ({ workArea: mocks.displayWorkArea })),
  },
}));

import {
  createPetWindowController,
  type PetWindowControllerHost,
} from "../src/main/pet/petWindowController";

function createWindow() {
  let bounds = { x: 100, y: 100, width: 160, height: 190 };
  let visible = false;
  return {
    id: 1,
    close: vi.fn(),
    getBounds: vi.fn(() => bounds),
    hide: vi.fn(() => {
      visible = false;
    }),
    isDestroyed: vi.fn(() => false),
    isVisible: vi.fn(() => visible),
    loadFile: vi.fn(),
    loadURL: vi.fn(),
    on: vi.fn((event: string, listener: () => void) => {
      if (event === "move") mocks.moveListener = listener;
      if (event === "closed") mocks.closedListener = listener;
    }),
    once: vi.fn((event: string, listener: () => void) => {
      if (event === "ready-to-show") mocks.readyListener = listener;
    }),
    setIgnoreMouseEvents: vi.fn(),
    setPosition: vi.fn((x: number, y: number) => {
      bounds = { ...bounds, x, y };
    }),
    setSkipTaskbar: vi.fn(),
    showInactive: vi.fn(() => {
      visible = true;
    }),
    webContents: {
      id: "pet",
      on: vi.fn(),
      send: vi.fn(),
      setWindowOpenHandler: vi.fn(),
    },
  };
}

function createHost(): PetWindowControllerHost {
  return {
    registerWindowSurface: vi.fn(),
    prepareWindowToShow: vi.fn(() => true),
    readPosition: vi.fn(() => undefined),
    writePosition: vi.fn(),
  };
}

describe("pet window lifecycle", () => {
  beforeEach(() => {
    mocks.created = createWindow();
    mocks.moveListener = undefined;
    mocks.readyListener = undefined;
    mocks.closedListener = undefined;
  });

  it("registers the pet role and only shows after renderer and ready-to-show handshakes", () => {
    const host = createHost();
    const controller = createPetWindowController(host);

    controller.setEnabled(true);

    expect(host.registerWindowSurface).toHaveBeenCalledWith(
      mocks.created,
      expect.objectContaining({ role: "pet", captureProtection: "stealth-only" }),
    );
    expect(mocks.created?.loadFile).toHaveBeenCalledWith(expect.stringContaining("index.html"), {
      query: { surface: "pet" },
    });
    // 渲染器先就开始，不能提前露出白窗。
    expect(mocks.created?.showInactive).not.toHaveBeenCalled();

    controller.setView({ state: "idle", revision: 1 });
    controller.handleReady();
    expect(mocks.created?.webContents.send).toHaveBeenCalledWith(PetChannels.State, {
      view: { state: "idle", revision: 1 },
    });
    expect(mocks.created?.showInactive).not.toHaveBeenCalled();

    mocks.readyListener?.();
    expect(mocks.created?.showInactive).toHaveBeenCalledOnce();

    controller.handleReady();
    expect(mocks.created?.showInactive).toHaveBeenCalledOnce();
  });

  it("stays hidden until the first state arrives", () => {
    const controller = createPetWindowController(createHost());

    controller.setEnabled(true);
    mocks.readyListener?.();
    controller.handleReady();

    expect(mocks.created?.showInactive).not.toHaveBeenCalled();

    controller.setView({ state: "working", revision: 1 });
    expect(mocks.created?.showInactive).toHaveBeenCalledOnce();
  });

  it("hides and restores the window around a capture", () => {
    const controller = createPetWindowController(createHost());
    controller.setEnabled(true);
    controller.setView({ state: "idle", revision: 1 });
    mocks.readyListener?.();
    controller.handleReady();

    expect(controller.hideForCapture()).toBe(true);
    expect(mocks.created?.hide).toHaveBeenCalledOnce();
    expect(controller.hideForCapture()).toBe(false);

    controller.restoreAfterCapture(true);
    expect(mocks.created?.showInactive).toHaveBeenCalledTimes(2);
  });
});
