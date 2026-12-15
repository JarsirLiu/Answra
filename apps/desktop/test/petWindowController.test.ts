import { PET_SPEECH_HOLD_MS, type PetActorView, PetChannels, type PetScene } from "@answra/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type FakeWindow = ReturnType<typeof createWindow>;

const mocks = vi.hoisted(() => ({
  created: undefined as FakeWindow | undefined,
  windowOptions: undefined as Record<string, unknown> | undefined,
  primaryWorkArea: { x: 0, y: 0, width: 800, height: 600 },
  displayWorkArea: { x: 0, y: 0, width: 800, height: 600 },
  cursorPoint: { x: 0, y: 0 },
  moveListener: undefined as (() => void) | undefined,
  readyListener: undefined as (() => void) | undefined,
  closedListener: undefined as (() => void) | undefined,
  overlay: {
    hide: vi.fn(),
    isFromSender: vi.fn(() => false),
    position: vi.fn(),
    setPassthrough: vi.fn(),
    show: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock("electron", () => ({
  app: { isPackaged: true },
  BrowserWindow: vi.fn(function (this: object, options?: Record<string, unknown>) {
    mocks.windowOptions = options;
    if (
      mocks.created &&
      typeof options?.x === "number" &&
      typeof options?.y === "number" &&
      typeof options?.width === "number" &&
      typeof options?.height === "number"
    ) {
      mocks.created.applyBounds({
        x: options.x,
        y: options.y,
        width: options.width,
        height: options.height,
      });
    }
    return mocks.created ?? this;
  }),
  screen: {
    getCursorScreenPoint: vi.fn(() => mocks.cursorPoint),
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
    applyBounds: (next: typeof initial) => {
      bounds = next;
    },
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

function createHost(
  saved: { x: number; y: number } | undefined = { x: 400, y: 300 },
): PetWindowControllerHost {
  return {
    registerWindowSurface: vi.fn(),
    prepareWindowToShow: vi.fn(() => true),
    readPosition: vi.fn(() => saved),
    writePosition: vi.fn(),
    overlay: mocks.overlay as never,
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

const trackedControllers: Array<ReturnType<typeof createPetWindowController>> = [];

function createTrackedController(host: PetWindowControllerHost) {
  const controller = createPetWindowController(host);
  trackedControllers.push(controller);
  return controller;
}

describe("pet window lifecycle", () => {
  beforeEach(() => {
    mocks.created = createWindow();
    mocks.windowOptions = undefined;
    mocks.cursorPoint = { x: 0, y: 0 };
    mocks.moveListener = undefined;
    mocks.readyListener = undefined;
    mocks.closedListener = undefined;
    for (const mock of Object.values(mocks.overlay)) mock.mockClear();
  });

  afterEach(() => {
    for (const controller of trackedControllers.splice(0)) controller.close();
    vi.useRealTimers();
  });

  it("registers the pet role and only shows after renderer and ready-to-show handshakes", () => {
    const host = createHost();
    const controller = createTrackedController(host);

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
    const controller = createTrackedController(createHost());

    controller.setEnabled(true);
    mocks.readyListener?.();
    controller.handleReady();

    expect(mocks.created?.showInactive).not.toHaveBeenCalled();

    controller.setScene(scene("working"));
    expect(mocks.created?.showInactive).toHaveBeenCalledOnce();
  });

  it("sends actor deltas and resizes when the layout changes", () => {
    const controller = createTrackedController(createHost());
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
    const controller = createTrackedController(createHost());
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

  it("routes speech to the overlay without resizing the pet window", () => {
    vi.useFakeTimers();
    const controller = createTrackedController(createHost());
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

    expect(mocks.created?.setBounds).not.toHaveBeenCalled();
    expect(mocks.overlay.show).toHaveBeenCalledWith(
      { x: 400, y: 300 },
      {
        speech: expect.objectContaining({ text: "好的", revision: 1 }),
        entriesOpen: false,
        contentShiftX: 0,
      },
    );

    // 同一气泡的后续文本只更新浮层内容，不碰宠物窗口。
    mocks.created?.setBounds.mockClear();
    controller.setSpeech({
      actorId: "conversation.general",
      text: "好的",
      tone: "reply",
      final: true,
      revision: 2,
    });
    expect(mocks.created?.setBounds).not.toHaveBeenCalled();
    expect(mocks.overlay.update).toHaveBeenCalledWith(
      expect.objectContaining({ speech: expect.objectContaining({ revision: 2 }) }),
    );

    vi.advanceTimersByTime(PET_SPEECH_HOLD_MS);
    expect(mocks.overlay.hide).toHaveBeenCalled();
    expect(mocks.created?.setBounds).not.toHaveBeenCalled();
  });

  it("shifts the overlay bubble inward at the left edge without moving the pet window", () => {
    vi.useFakeTimers();
    mocks.created = createWindow({ x: 0, y: 0, width: 128, height: 156 });
    const controller = createTrackedController(createHost({ x: 0, y: 0 }));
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
    expect(mocks.created?.setBounds).not.toHaveBeenCalled();
    expect(mocks.overlay.show).toHaveBeenCalledWith(
      { x: 0, y: 0 },
      expect.objectContaining({ contentShiftX: 66 }),
    );

    // 展开态的移窗事件不能被工作区回推。
    mocks.moveListener?.();
    expect(mocks.created?.setPosition).not.toHaveBeenCalled();

    vi.advanceTimersByTime(PET_SPEECH_HOLD_MS);
    expect(mocks.overlay.hide).toHaveBeenCalled();
  });

  it("shifts the overlay bubble inward at the right edge without moving the pet window", () => {
    vi.useFakeTimers();
    mocks.created = createWindow({ x: 672, y: 100, width: 128, height: 156 });
    const controller = createTrackedController(createHost({ x: 672, y: 100 }));
    controller.setEnabled(true);
    controller.setScene(scene("idle"));
    mocks.readyListener?.();
    controller.handleReady();
    mocks.created?.setBounds.mockClear();

    controller.setSpeech({
      actorId: "conversation.general",
      text: "右侧气泡",
      tone: "reply",
      final: true,
      revision: 1,
    });
    expect(mocks.created?.setBounds).not.toHaveBeenCalled();
    expect(mocks.overlay.show).toHaveBeenCalledWith(
      { x: 672, y: 100 },
      expect.objectContaining({ contentShiftX: -66 }),
    );
  });

  it("drives the overlay fan without resizing the pet window, and hides it in office", () => {
    vi.useFakeTimers();
    mocks.cursorPoint = { x: 464, y: 380 };
    const controller = createTrackedController(createHost());
    controller.setEnabled(true);
    controller.setScene(scene("idle"));
    mocks.readyListener?.();
    controller.handleReady();
    vi.advanceTimersByTime(200);
    mocks.created?.setBounds.mockClear();

    expect(mocks.created?.setBounds).not.toHaveBeenCalled();
    expect(mocks.overlay.show).toHaveBeenCalledWith(
      { x: 400, y: 300 },
      expect.objectContaining({ entriesOpen: true }),
    );

    mocks.moveListener?.();
    expect(mocks.created?.setPosition).not.toHaveBeenCalled();

    controller.setSpeech({
      actorId: "conversation.general",
      text: "好的",
      tone: "reply",
      final: true,
      revision: 1,
    });
    expect(mocks.overlay.update).toHaveBeenCalledWith(
      expect.objectContaining({ entriesOpen: true, speech: expect.anything() }),
    );
    expect(mocks.created?.setBounds).not.toHaveBeenCalled();

    vi.advanceTimersByTime(PET_SPEECH_HOLD_MS);
    expect(mocks.created?.setBounds).not.toHaveBeenCalled();

    controller.dismissEntries();
    expect(mocks.overlay.hide).toHaveBeenCalled();

    vi.advanceTimersByTime(200);
    expect(mocks.overlay.show).toHaveBeenCalledWith(
      { x: 400, y: 300 },
      expect.objectContaining({ entriesOpen: true }),
    );

    controller.setLayout("office");
    expect(mocks.created?.setBounds).toHaveBeenLastCalledWith({
      x: 8,
      y: 96,
      width: 520,
      height: 360,
    });
    expect(mocks.overlay.hide).toHaveBeenCalled();
    mocks.created?.setBounds.mockClear();
    vi.advanceTimersByTime(200);
    expect(mocks.created?.setBounds).not.toHaveBeenCalled();
  });

  it("shifts the overlay fan inward at work-area edges without resizing", () => {
    vi.useFakeTimers();
    mocks.cursorPoint = { x: 60, y: 180 };
    mocks.created = createWindow({ x: 0, y: 100, width: 128, height: 156 });
    const controller = createTrackedController(createHost({ x: 0, y: 100 }));
    controller.setEnabled(true);
    controller.setScene(scene("idle"));
    mocks.readyListener?.();
    controller.handleReady();
    vi.advanceTimersByTime(200);
    mocks.created?.setBounds.mockClear();

    // 左边贴边：入口弧右移 80，宠物窗口尺寸不变。
    expect(mocks.created?.setBounds).not.toHaveBeenCalled();
    expect(mocks.overlay.show).toHaveBeenCalledWith(
      { x: 0, y: 100 },
      expect.objectContaining({ contentShiftX: 80 }),
    );

    controller.close();
    mocks.cursorPoint = { x: 732, y: 180 };
    mocks.created = createWindow({ x: 672, y: 100, width: 128, height: 156 });
    const right = createTrackedController(createHost({ x: 672, y: 100 }));
    right.setEnabled(true);
    right.setScene(scene("idle"));
    mocks.readyListener?.();
    right.handleReady();
    vi.advanceTimersByTime(200);
    mocks.created?.setBounds.mockClear();

    expect(mocks.created?.setBounds).not.toHaveBeenCalled();
    expect(mocks.overlay.show).toHaveBeenCalledWith(
      { x: 672, y: 100 },
      expect.objectContaining({ contentShiftX: -80 }),
    );
  });

  it("polls the system cursor to open on hover and pauses while dragging", () => {
    vi.useFakeTimers();
    mocks.cursorPoint = { x: 464, y: 380 };
    const controller = createTrackedController(createHost());
    controller.setEnabled(true);
    controller.setScene(scene("idle"));
    mocks.readyListener?.();
    controller.handleReady();

    // 光标落在宠物命中盒内，150ms 后展开浮层；宠物窗口尺寸不动。
    vi.advanceTimersByTime(40);
    expect(mocks.overlay.show).not.toHaveBeenCalled();
    vi.advanceTimersByTime(150);
    expect(mocks.overlay.show).toHaveBeenCalledWith(
      { x: 400, y: 300 },
      expect.objectContaining({ entriesOpen: true }),
    );
    expect(mocks.created?.setBounds).not.toHaveBeenCalled();

    // 拖窗期间取消待展开，不再重复弹出。
    mocks.created?.applyBounds({ x: 450, y: 300, width: 128, height: 156 });
    mocks.moveListener?.();
    mocks.overlay.show.mockClear();
    mocks.cursorPoint = { x: 514, y: 380 };
    vi.advanceTimersByTime(40);
    expect(mocks.overlay.show).not.toHaveBeenCalled();

    // 光标离开命中区域，越过拖窗宽限后再过 200ms 收起浮层。
    mocks.cursorPoint = { x: 1400, y: 900 };
    vi.advanceTimersByTime(400);
    expect(mocks.overlay.hide).toHaveBeenCalled();

    controller.setLayout("office");
    mocks.overlay.show.mockClear();
    mocks.cursorPoint = { x: 464, y: 380 };
    vi.advanceTimersByTime(400);
    expect(mocks.overlay.show).not.toHaveBeenCalled();
  });

  it("ignores speech while the pet is disabled", () => {
    const controller = createTrackedController(createHost());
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
    const controller = createTrackedController(host);
    controller.setLayout("office");
    controller.setEnabled(true);

    expect(mocks.windowOptions).toMatchObject({ x: 8, y: 96, width: 520, height: 360 });

    controller.setEnabled(false);
    expect(host.writePosition).toHaveBeenCalledWith({ x: 400, y: 300 });
  });
});
