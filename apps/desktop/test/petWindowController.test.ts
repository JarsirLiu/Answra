import { PET_SPEECH_HOLD_MS, type PetActorView, PetChannels, type PetScene } from "@answra/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type FakeWindow = ReturnType<typeof createWindow>;

const mocks = vi.hoisted(() => ({
  created: undefined as FakeWindow | undefined,
  windowOptions: undefined as Record<string, unknown> | undefined,
  primaryWorkArea: { x: 0, y: 0, width: 800, height: 600 },
  displayBounds: { x: 0, y: 0, width: 800, height: 600 },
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
    getDisplayMatching: vi.fn(() => ({
      bounds: mocks.displayBounds,
      workArea: mocks.displayWorkArea,
    })),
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
    mocks.primaryWorkArea = { x: 0, y: 0, width: 800, height: 600 };
    mocks.displayBounds = { x: 0, y: 0, width: 800, height: 600 };
    mocks.displayWorkArea = { x: 0, y: 0, width: 800, height: 600 };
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

  it("prewarms one detached overlay window and only updates its view on click", () => {
    const controller = createTrackedController(createHost());
    controller.setEnabled(true);
    controller.setScene(scene("idle"));
    mocks.readyListener?.();
    controller.handleReady();

    // 宠物启动即挂载独立透明浮层，内容为空，不碰宠物窗口尺寸。
    expect(mocks.overlay.show).toHaveBeenCalledOnce();
    expect(mocks.overlay.show).toHaveBeenCalledWith(
      { x: 400, y: 300 },
      { speech: undefined, entriesOpen: false, contentShiftX: 0 },
    );
    expect(mocks.overlay.hide).not.toHaveBeenCalled();
    mocks.created?.setBounds.mockClear();
    mocks.overlay.show.mockClear();

    controller.toggleEntries();
    expect(mocks.overlay.show).not.toHaveBeenCalled();
    expect(mocks.overlay.hide).not.toHaveBeenCalled();
    expect(mocks.overlay.position).toHaveBeenLastCalledWith({ x: 400, y: 300 });
    expect(mocks.overlay.update).toHaveBeenLastCalledWith({
      speech: undefined,
      entriesOpen: true,
      contentShiftX: 0,
    });
    expect(mocks.created?.setBounds).not.toHaveBeenCalled();

    controller.dismissEntries();
    expect(mocks.overlay.show).not.toHaveBeenCalled();
    expect(mocks.overlay.hide).not.toHaveBeenCalled();
    expect(mocks.overlay.update).toHaveBeenLastCalledWith({
      speech: undefined,
      entriesOpen: false,
      contentShiftX: 0,
    });
  });

  it("routes speech to the overlay without resizing the pet window", () => {
    vi.useFakeTimers();
    const controller = createTrackedController(createHost());
    controller.setEnabled(true);
    controller.setScene(scene("idle"));
    mocks.readyListener?.();
    controller.handleReady();
    mocks.created?.setBounds.mockClear();
    mocks.overlay.update.mockClear();

    controller.setSpeech({
      actorId: "conversation.general",
      text: "好的",
      tone: "reply",
      final: true,
      revision: 1,
    });

    expect(mocks.created?.setBounds).not.toHaveBeenCalled();
    expect(mocks.overlay.update).toHaveBeenCalledWith({
      speech: expect.objectContaining({ text: "好的", revision: 1 }),
      entriesOpen: false,
      contentShiftX: 0,
    });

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
    expect(mocks.overlay.update).toHaveBeenLastCalledWith({
      speech: undefined,
      entriesOpen: false,
      contentShiftX: 0,
    });
    expect(mocks.overlay.hide).not.toHaveBeenCalled();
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
    expect(mocks.overlay.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ contentShiftX: 66 }),
    );

    // 展开态的移窗事件不能被工作区回推。
    mocks.moveListener?.();
    expect(mocks.created?.setPosition).not.toHaveBeenCalled();

    vi.advanceTimersByTime(PET_SPEECH_HOLD_MS);
    expect(mocks.overlay.update).toHaveBeenLastCalledWith({
      speech: undefined,
      entriesOpen: false,
      contentShiftX: 0,
    });
    expect(mocks.overlay.hide).not.toHaveBeenCalled();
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
    expect(mocks.overlay.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ contentShiftX: -66 }),
    );
  });

  it("opens and closes the overlay fan by click action without resizing, and hides it in office", () => {
    vi.useFakeTimers();
    const controller = createTrackedController(createHost());
    controller.setEnabled(true);
    controller.setScene(scene("idle"));
    mocks.readyListener?.();
    controller.handleReady();
    mocks.created?.setBounds.mockClear();
    mocks.overlay.show.mockClear();

    controller.toggleEntries();
    expect(mocks.created?.setBounds).not.toHaveBeenCalled();
    expect(mocks.overlay.show).not.toHaveBeenCalled();
    expect(mocks.overlay.update).toHaveBeenCalledWith(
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
    expect(mocks.overlay.hide).not.toHaveBeenCalled();
    expect(mocks.overlay.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ entriesOpen: false }),
    );

    // 再次点击宠物打开入口同样只更新内容，办公室才真正隐藏浮层窗口。
    controller.toggleEntries();
    expect(mocks.overlay.show).not.toHaveBeenCalled();
    expect(mocks.overlay.update).toHaveBeenLastCalledWith(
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
    mocks.created = createWindow({ x: 0, y: 100, width: 128, height: 156 });
    const controller = createTrackedController(createHost({ x: 0, y: 100 }));
    controller.setEnabled(true);
    controller.setScene(scene("idle"));
    mocks.readyListener?.();
    controller.handleReady();
    controller.toggleEntries();
    mocks.created?.setBounds.mockClear();

    // 左边贴边：入口弧右移，宠物窗口尺寸不变。
    expect(mocks.created?.setBounds).not.toHaveBeenCalled();
    expect(mocks.overlay.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ entriesOpen: true, contentShiftX: 57 }),
    );

    // 气泡（244）与入口弧（226）同时可见时按更宽的气泡夹取，避免气泡贴边溢出。
    controller.setSpeech({
      actorId: "conversation.general",
      text: "好的",
      tone: "reply",
      final: true,
      revision: 1,
    });
    expect(mocks.overlay.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ entriesOpen: true, contentShiftX: 66 }),
    );

    controller.close();
    mocks.created = createWindow({ x: 672, y: 100, width: 128, height: 156 });
    const right = createTrackedController(createHost({ x: 672, y: 100 }));
    right.setEnabled(true);
    right.setScene(scene("idle"));
    mocks.readyListener?.();
    right.handleReady();
    right.toggleEntries();
    mocks.created?.setBounds.mockClear();

    expect(mocks.created?.setBounds).not.toHaveBeenCalled();
    expect(mocks.overlay.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ entriesOpen: true, contentShiftX: -57 }),
    );
    right.setSpeech({
      actorId: "conversation.general",
      text: "好的",
      tone: "reply",
      final: true,
      revision: 1,
    });
    expect(mocks.overlay.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ entriesOpen: true, contentShiftX: -66 }),
    );
  });

  it("polls the cursor only for passthrough and auto-closes click-opened entries after leaving", () => {
    vi.useFakeTimers();
    mocks.cursorPoint = { x: 464, y: 380 };
    const controller = createTrackedController(createHost());
    controller.setEnabled(true);
    controller.setScene(scene("idle"));
    mocks.readyListener?.();
    controller.handleReady();
    mocks.created?.setIgnoreMouseEvents.mockClear();
    mocks.overlay.setPassthrough.mockClear();
    mocks.overlay.show.mockClear();

    // 悬浮在宠物上不再自动展开，只把宠物窗口切到可点击。
    vi.advanceTimersByTime(200);
    expect(mocks.overlay.show).not.toHaveBeenCalled();
    expect(mocks.created?.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, {
      forward: true,
    });

    controller.toggleEntries();
    expect(mocks.overlay.update).toHaveBeenCalledWith(
      expect.objectContaining({ entriesOpen: true }),
    );

    // 光标移到入口弧：入口浮层可点，宠物窗口穿透。
    mocks.cursorPoint = { x: 460, y: 300 };
    vi.advanceTimersByTime(40);
    expect(mocks.overlay.setPassthrough).toHaveBeenLastCalledWith(false);
    expect(mocks.created?.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, {
      forward: true,
    });

    // 离开宠物与入口弧后，经过收起宽限再清空入口内容，但浮层窗口常驻不隐藏。
    mocks.cursorPoint = { x: 1400, y: 900 };
    vi.advanceTimersByTime(40);
    expect(mocks.overlay.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ entriesOpen: false }),
    );
    vi.advanceTimersByTime(200);
    expect(mocks.overlay.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ entriesOpen: false }),
    );
    expect(mocks.overlay.hide).not.toHaveBeenCalled();
    expect(mocks.overlay.show).not.toHaveBeenCalled();

    controller.setLayout("office");
    mocks.overlay.show.mockClear();
    mocks.cursorPoint = { x: 464, y: 380 };
    vi.advanceTimersByTime(400);
    expect(mocks.overlay.show).not.toHaveBeenCalled();
  });

  it("recomputes the overlay anchor when auto-close fires after the window moved", () => {
    vi.useFakeTimers();
    mocks.cursorPoint = { x: 464, y: 380 };
    const controller = createTrackedController(createHost());
    controller.setEnabled(true);
    controller.setScene(scene("idle"));
    mocks.readyListener?.();
    controller.handleReady();
    controller.setSpeech({
      actorId: "conversation.general",
      text: "好的",
      tone: "reply",
      final: true,
      revision: 1,
    });
    controller.toggleEntries();

    mocks.cursorPoint = { x: 1400, y: 900 };
    vi.advanceTimersByTime(40);
    mocks.created?.applyBounds({ x: 100, y: 300, width: 128, height: 156 });
    mocks.moveListener?.();
    mocks.overlay.position.mockClear();
    mocks.overlay.update.mockClear();
    vi.advanceTimersByTime(200);

    expect(mocks.overlay.position).toHaveBeenLastCalledWith({ x: 100, y: 300 });
    expect(mocks.overlay.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ entriesOpen: false }),
    );
  });

  it("moves the window with the system cursor while dragging and persists on release", () => {
    vi.useFakeTimers();
    const host = createHost();
    const controller = createTrackedController(host);
    controller.setEnabled(true);
    controller.setScene(scene("idle"));
    mocks.readyListener?.();
    controller.handleReady();
    mocks.cursorPoint = { x: 464, y: 380 };
    mocks.created?.setPosition.mockClear();

    controller.setDragging(true);
    mocks.cursorPoint = { x: 500, y: 400 };
    vi.advanceTimersByTime(16);
    expect(mocks.created?.setPosition).toHaveBeenCalledWith(436, 320, false);

    controller.setDragging(false);
    mocks.created?.setPosition.mockClear();
    mocks.cursorPoint = { x: 600, y: 500 };
    vi.advanceTimersByTime(64);
    expect(mocks.created?.setPosition).not.toHaveBeenCalled();

    vi.advanceTimersByTime(200);
    expect(host.writePosition).toHaveBeenCalled();
  });

  it("lets a drag reach the screen edge while keeping 20% of the character on screen", () => {
    vi.useFakeTimers();
    const controller = createTrackedController(createHost());
    controller.setEnabled(true);
    controller.setScene(scene("idle"));
    mocks.readyListener?.();
    controller.handleReady();
    mocks.cursorPoint = { x: 464, y: 380 };
    controller.setDragging(true);
    mocks.created?.setPosition.mockClear();

    // 光标到屏幕边缘时桌宠跟着贴边/半出屏，不再被整窗锁在屏幕内留出大块空隙。
    mocks.cursorPoint = { x: 799, y: 599 };
    vi.advanceTimersByTime(16);
    expect(mocks.created?.setPosition).toHaveBeenLastCalledWith(735, 519, false);

    // 继续往外拖到角落：角色按钮（窗口内 16,42 起 96×96）仍需保留 20% 面积，
    // 两轴同时越界时按等比例保留 43×43px（1849/9216，约 20.1%）。
    mocks.cursorPoint = { x: 2000, y: 2000 };
    vi.advanceTimersByTime(16);
    expect(mocks.created?.setPosition).toHaveBeenLastCalledWith(741, 515, false);

    // 指针继续超界时不再反复 setPosition；move 兜底也不会回推形成边缘闪烁。
    mocks.created?.setPosition.mockClear();
    mocks.moveListener?.();
    vi.advanceTimersByTime(64);
    expect(mocks.created?.setPosition).not.toHaveBeenCalled();

    // 从屏幕外把光标拖回来，桌宠立即回到屏幕内。
    mocks.cursorPoint = { x: 620, y: 420 };
    vi.advanceTimersByTime(16);
    expect(mocks.created?.setPosition).toHaveBeenLastCalledWith(556, 340, false);

    // 反向拖出左上角也保留约 20% 面积的可拖回区域（43×43px）。
    mocks.cursorPoint = { x: -2000, y: -2000 };
    vi.advanceTimersByTime(16);
    expect(mocks.created?.setPosition).toHaveBeenLastCalledWith(-69, -95, false);
    mocks.created?.setPosition.mockClear();
    mocks.moveListener?.();
    vi.advanceTimersByTime(64);
    expect(mocks.created?.setPosition).not.toHaveBeenCalled();

    controller.setDragging(false);
  });

  it("clamps an externally moved pet back to the visible boundary even while speech is visible", () => {
    vi.useFakeTimers();
    const controller = createTrackedController(createHost());
    controller.setEnabled(true);
    controller.setScene(scene("idle"));
    mocks.readyListener?.();
    controller.handleReady();
    controller.setSpeech({
      actorId: "conversation.general",
      text: "贴边也要回来",
      tone: "reply",
      final: true,
      revision: 1,
    });
    mocks.created?.applyBounds({ x: 100, y: 700, width: 128, height: 156 });
    mocks.created?.setPosition.mockClear();

    mocks.moveListener?.();

    // 横向完整保留，纵向超出下边界：贴边保留整整 20px 高（20% 面积）即停止。
    expect(mocks.created?.setPosition).toHaveBeenCalledWith(100, 538, false);

    // 只横向部分出屏（-30，角色按钮仍可见 82/96 宽）且纵向完整时，不强行拉回屏内。
    mocks.created?.setPosition.mockClear();
    mocks.created?.applyBounds({ x: -30, y: 400, width: 128, height: 156 });
    mocks.moveListener?.();
    expect(mocks.created?.setPosition).not.toHaveBeenCalled();
  });

  it("keeps a saved position on a secondary display instead of clamping it onto the primary", () => {
    mocks.displayBounds = { x: 800, y: 0, width: 800, height: 600 };
    mocks.displayWorkArea = { x: 800, y: 0, width: 800, height: 600 };
    const controller = createTrackedController(createHost({ x: 1500, y: 500 }));
    controller.setEnabled(true);

    expect(mocks.windowOptions).toMatchObject({ x: 1500, y: 500, width: 128, height: 156 });
  });

  it("dismisses an open fan when a drag starts", () => {
    vi.useFakeTimers();
    mocks.cursorPoint = { x: 464, y: 380 };
    const controller = createTrackedController(createHost());
    controller.setEnabled(true);
    controller.setScene(scene("idle"));
    mocks.readyListener?.();
    controller.handleReady();
    controller.toggleEntries();

    controller.setDragging(true);
    expect(mocks.overlay.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ entriesOpen: false }),
    );
    expect(mocks.overlay.hide).not.toHaveBeenCalled();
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
