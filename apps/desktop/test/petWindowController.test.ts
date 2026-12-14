import { PET_SPEECH_HOLD_MS, type PetActorView, PetChannels, type PetScene } from "@answra/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type FakeWindow = ReturnType<typeof createWindow>;

const mocks = vi.hoisted(() => ({
  created: undefined as FakeWindow | undefined,
  windowOptions: undefined as Record<string, unknown> | undefined,
  primaryWorkArea: { x: 0, y: 0, width: 800, height: 600 },
  displayWorkArea: { x: 0, y: 0, width: 800, height: 600 },
  moveListener: undefined as (() => void) | undefined,
  readyListener: undefined as (() => void) | undefined,
  closedListener: undefined as (() => void) | undefined,
}));

vi.mock("electron", () => ({
  app: { isPackaged: true },
  BrowserWindow: vi.fn(function (this: object, options?: Record<string, unknown>) {
    mocks.windowOptions = options;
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

function createWindow(initial = { x: 400, y: 300, width: 128, height: 156 }) {
  let bounds = initial;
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
    setBounds: vi.fn((next: typeof bounds) => {
      bounds = next;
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

function actor(state: PetActorView["state"], revision: number): PetActorView {
  return {
    actorId: "conversation.general",
    mode: "conversation",
    label: "对话",
    state,
    conversationCount: 1,
    revision,
  };
}

function scene(state: PetActorView["state"] = "idle"): PetScene {
  return {
    layout: "single",
    primaryActorId: "conversation.general",
    actors: [actor(state, 1)],
  };
}

describe("pet window lifecycle", () => {
  beforeEach(() => {
    mocks.created = createWindow();
    mocks.windowOptions = undefined;
    mocks.moveListener = undefined;
    mocks.readyListener = undefined;
    mocks.closedListener = undefined;
  });

  afterEach(() => {
    vi.useRealTimers();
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

    controller.setScene(scene("idle"));
    controller.handleReady();
    expect(mocks.created?.webContents.send).toHaveBeenCalledWith(PetChannels.Scene, scene("idle"));
    expect(mocks.created?.showInactive).not.toHaveBeenCalled();

    mocks.readyListener?.();
    expect(mocks.created?.showInactive).toHaveBeenCalledOnce();

    controller.handleReady();
    expect(mocks.created?.showInactive).toHaveBeenCalledOnce();
  });

  it("stays hidden until the first scene arrives", () => {
    const controller = createPetWindowController(createHost());

    controller.setEnabled(true);
    mocks.readyListener?.();
    controller.handleReady();

    expect(mocks.created?.showInactive).not.toHaveBeenCalled();

    controller.setScene(scene("working"));
    expect(mocks.created?.showInactive).toHaveBeenCalledOnce();
  });

  it("sends actor deltas and resizes when the layout changes", () => {
    const controller = createPetWindowController(createHost());
    controller.setEnabled(true);
    controller.setScene(scene("idle"));
    mocks.readyListener?.();
    controller.handleReady();
    mocks.created?.webContents.send.mockClear();

    controller.setActor({
      actorId: "conversation.general",
      view: actor("working", 2),
    });
    expect(mocks.created?.webContents.send).toHaveBeenCalledWith(PetChannels.Actor, {
      actorId: "conversation.general",
      view: expect.objectContaining({ state: "working", revision: 2 }),
    });

    controller.setLayout("office");
    expect(mocks.created?.setBounds).toHaveBeenCalledWith({
      x: 8,
      y: 96,
      width: 520,
      height: 360,
    });
  });

  it("hides and restores the window around a capture", () => {
    const controller = createPetWindowController(createHost());
    controller.setEnabled(true);
    controller.setScene(scene("idle"));
    mocks.readyListener?.();
    controller.handleReady();

    expect(controller.hideForCapture()).toBe(true);
    expect(mocks.created?.hide).toHaveBeenCalledOnce();
    expect(controller.hideForCapture()).toBe(false);

    controller.restoreAfterCapture(true);
    expect(mocks.created?.showInactive).toHaveBeenCalledTimes(2);
  });

  it("expands for speech, keeps the character anchored and collapses after the hold", () => {
    vi.useFakeTimers();
    const controller = createPetWindowController(createHost());
    controller.setEnabled(true);
    controller.setScene(scene("idle"));
    mocks.readyListener?.();
    controller.handleReady();
    mocks.created?.setBounds.mockClear();

    controller.setSpeech({
      actorId: "conversation.general",
      text: "好的",
      tone: "reply",
      final: true,
      revision: 1,
    });

    expect(mocks.created?.webContents.send).toHaveBeenCalledWith(
      PetChannels.Speech,
      expect.objectContaining({ text: "好的", revision: 1 }),
    );
    expect(mocks.created?.setBounds).toHaveBeenCalledWith({
      x: 268,
      y: 208,
      width: 260,
      height: 248,
    });

    // 同一气泡的后续文本不重复扩窗，只重置保留计时。
    mocks.created?.setBounds.mockClear();
    controller.setSpeech({
      actorId: "conversation.general",
      text: "好的，",
      tone: "reply",
      final: true,
      revision: 2,
    });
    expect(mocks.created?.setBounds).not.toHaveBeenCalled();

    vi.advanceTimersByTime(PET_SPEECH_HOLD_MS);
    expect(mocks.created?.setBounds).toHaveBeenCalledWith({
      x: 400,
      y: 300,
      width: 128,
      height: 156,
    });
  });

  it("keeps the character anchored at the left edge instead of pushing it inward", () => {
    vi.useFakeTimers();
    mocks.created = createWindow({ x: 0, y: 0, width: 128, height: 156 });
    const controller = createPetWindowController(createHost());
    controller.setEnabled(true);
    controller.setScene(scene("idle"));
    mocks.readyListener?.();
    controller.handleReady();
    mocks.created?.setBounds.mockClear();

    controller.setSpeech({
      actorId: "conversation.general",
      text: "贴边的气泡",
      tone: "reply",
      final: true,
      revision: 1,
    });
    expect(mocks.created?.setBounds).toHaveBeenLastCalledWith({
      x: -132,
      y: -92,
      width: 260,
      height: 248,
    });

    // 展开态的移窗事件不能再按工作区回推，否则角色会被挤回屏幕内。
    mocks.moveListener?.();
    expect(mocks.created?.setPosition).not.toHaveBeenCalled();

    vi.advanceTimersByTime(PET_SPEECH_HOLD_MS);
    expect(mocks.created?.setBounds).toHaveBeenLastCalledWith({
      x: 0,
      y: 0,
      width: 128,
      height: 156,
    });
  });

  it("ignores speech while the pet is disabled", () => {
    const controller = createPetWindowController(createHost());
    controller.setScene(scene("idle"));
    mocks.readyListener?.();
    controller.handleReady();
    mocks.created?.setBounds.mockClear();
    mocks.created?.webContents.send.mockClear();

    controller.setSpeech({
      actorId: "conversation.general",
      text: "不该显示",
      tone: "reply",
      final: true,
      revision: 1,
    });

    expect(mocks.created?.setBounds).not.toHaveBeenCalled();
    expect(mocks.created?.webContents.send).not.toHaveBeenCalled();
  });

  it("creates a larger layout anchored to the saved compact position", () => {
    const host = {
      ...createHost(),
      readPosition: vi.fn(() => ({ x: 400, y: 300 })),
    };
    const controller = createPetWindowController(host);
    controller.setLayout("office");
    controller.setEnabled(true);

    expect(mocks.windowOptions).toMatchObject({ x: 8, y: 96, width: 520, height: 360 });

    controller.setEnabled(false);
    expect(host.writePosition).toHaveBeenCalledWith({ x: 400, y: 300 });
  });
});
