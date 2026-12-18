import { describe, expect, it, vi } from "vitest";
import { createWindowSurfaceRegistry } from "../src/main/windowSurfaceRegistry";

class MockWindow {
  static nextId = 1;
  readonly id = MockWindow.nextId++;
  readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  destroyed = false;
  visible = false;
  focusable = false;
  alwaysOnTop = true;
  parent: MockWindow | null = null;
  hide = vi.fn(() => {
    this.visible = false;
  });
  setAlwaysOnTop = vi.fn((top: boolean) => {
    this.alwaysOnTop = top;
  });
  setFocusable = vi.fn((focusable: boolean) => {
    this.focusable = focusable;
  });
  setParentWindow = vi.fn((parent: MockWindow | null) => {
    this.parent = parent;
  });
  getMediaSourceId = vi.fn(() => `window:${this.id}`);
  moveAbove = vi.fn();
  moveTop = vi.fn();
  isDestroyed = () => this.destroyed;
  isVisible = () => this.visible;
  isFocusable = () => this.focusable;
  isAlwaysOnTop = () => this.alwaysOnTop;

  on(event: string, listener: (...args: unknown[]) => void) {
    const listeners = this.listeners.get(event) ?? new Set();
    listeners.add(listener);
    this.listeners.set(event, listeners);
    return this;
  }

  once(event: string, listener: (...args: unknown[]) => void) {
    const onceListener = (...args: unknown[]) => {
      this.removeListener(event, onceListener);
      listener(...args);
    };
    return this.on(event, onceListener);
  }

  removeListener(event: string, listener: (...args: unknown[]) => void) {
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  emit(event: string) {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener();
  }
}

describe("window surface registry", () => {
  it("applies role policies and centralizes native focus events", () => {
    const applyCaptureProtection = vi.fn(() => true);
    const registry = createWindowSurfaceRegistry({
      applyCaptureProtection,
      platform: "win32",
    });
    registry.setStealthEnabled(false);
    const main = new MockWindow();
    const focusEvents: unknown[] = [];
    registry.register(main as never, { role: "main", captureProtection: "stealth-only" });

    // Windows 用 screen-saver 档：floating 会被 Electron 移到任务栏之下，全屏应用可盖住它。
    expect(main.setAlwaysOnTop).toHaveBeenCalledWith(true, "screen-saver");
    // Normal mode keeps the main surface focusable for text entry.
    expect(main.setFocusable).toHaveBeenLastCalledWith(true);

    const unsubscribe = registry.subscribeFocus((event) => focusEvents.push(event));
    main.emit("focus");
    expect(registry.focusedWindow).toBe(main);
    expect(focusEvents).toEqual([{ window: main, focused: true, visible: false }]);
    unsubscribe();
    main.emit("blur");
    expect(focusEvents).toHaveLength(1);

    registry.setStealthEnabled(true);
    expect(main.setFocusable).toHaveBeenLastCalledWith(false);
  });

  it("keeps the browser window focusable and outside the topmost group under stealth", () => {
    const applyCaptureProtection = vi.fn(() => true);
    const registry = createWindowSurfaceRegistry({
      applyCaptureProtection,
      platform: "win32",
    });
    registry.setStealthEnabled(true);
    const browser = new MockWindow();
    registry.register(browser as never, {
      role: "browser",
      captureProtection: "stealth-only",
      failClosed: true,
    });

    expect(browser.setAlwaysOnTop).not.toHaveBeenCalled();
    expect(browser.setFocusable).not.toHaveBeenCalled();
    expect(applyCaptureProtection).toHaveBeenCalledWith(browser, true);
  });

  it("keeps the computer guide transparent to input while always protected from capture", () => {
    const applyCaptureProtection = vi.fn(() => true);
    const registry = createWindowSurfaceRegistry({
      applyCaptureProtection,
      platform: "win32",
    });
    registry.setStealthEnabled(false);
    const overlay = new MockWindow();
    registry.register(overlay as never, { role: "computer-overlay", captureProtection: "always" });

    expect(overlay.setAlwaysOnTop).toHaveBeenCalledWith(true, "pop-up-menu");
    expect(overlay.setFocusable).toHaveBeenCalledWith(false);
    expect(applyCaptureProtection).toHaveBeenCalledWith(overlay, true);
  });

  it("makes the main surface non-activating only while stealth is enabled", () => {
    const registry = createWindowSurfaceRegistry({
      applyCaptureProtection: () => true,
      platform: "win32",
    });
    registry.setStealthEnabled(false);
    const main = new MockWindow();
    registry.register(main as never, { role: "main", captureProtection: "stealth-only" });

    expect(main.focusable).toBe(true);
    registry.setStealthEnabled(true);
    expect(main.focusable).toBe(false);
    registry.setStealthEnabled(false);
    expect(main.focusable).toBe(true);
  });

  it("stays non-activating until the renderer reports the persisted stealth setting", () => {
    const registry = createWindowSurfaceRegistry({
      applyCaptureProtection: () => true,
      platform: "win32",
    });
    const main = new MockWindow();
    registry.register(main as never, { role: "main", captureProtection: "stealth-only" });

    expect(main.focusable).toBe(false);
    registry.setStealthEnabled(false);
    expect(main.focusable).toBe(true);
  });

  it("keeps the main surface focusable on platforms without the non-activating policy", () => {
    const registry = createWindowSurfaceRegistry({
      applyCaptureProtection: () => true,
      platform: "darwin",
    });
    const main = new MockWindow();

    registry.register(main as never, { role: "main", captureProtection: "never" });

    expect(main.setFocusable).not.toHaveBeenCalled();
  });

  it("keeps the reply surface focusable normally and non-activating while stealth is enabled", () => {
    const registry = createWindowSurfaceRegistry({
      applyCaptureProtection: () => true,
      platform: "win32",
    });
    registry.setStealthEnabled(false);
    const reply = new MockWindow();
    registry.register(reply as never, { role: "reply-bar", captureProtection: "stealth-only" });

    expect(reply.setFocusable).toHaveBeenLastCalledWith(true);
    registry.setStealthEnabled(true);
    expect(reply.setFocusable).toHaveBeenLastCalledWith(false);
    registry.setStealthEnabled(false);
    expect(reply.setFocusable).toHaveBeenLastCalledWith(true);
  });

  it("keeps the declarative surface focusable normally and non-activating in stealth", () => {
    const registry = createWindowSurfaceRegistry({
      applyCaptureProtection: () => true,
      platform: "win32",
    });
    registry.setStealthEnabled(false);
    const surface = new MockWindow();
    registry.register(surface as never, { role: "surface", captureProtection: "stealth-only" });

    expect(surface.setFocusable).toHaveBeenLastCalledWith(true);
    registry.setStealthEnabled(true);
    expect(surface.setFocusable).toHaveBeenLastCalledWith(false);
    registry.setStealthEnabled(false);
    expect(surface.setFocusable).toHaveBeenLastCalledWith(true);
  });

  it("reasserts the Windows non-activating policy after blur or hide only when it drifted", () => {
    const registry = createWindowSurfaceRegistry({
      applyCaptureProtection: () => true,
      platform: "win32",
    });
    const main = new MockWindow();
    registry.register(main as never, { role: "main", captureProtection: "never" });
    registry.setStealthEnabled(true);
    main.setFocusable.mockClear();

    main.focusable = true;
    main.emit("blur");
    expect(main.setFocusable).toHaveBeenCalledOnce();
    expect(main.focusable).toBe(false);

    main.emit("hide");
    expect(main.setFocusable).toHaveBeenCalledOnce();

    main.focusable = true;
    main.emit("hide");
    expect(main.setFocusable).toHaveBeenCalledTimes(2);
    expect(main.focusable).toBe(false);
  });

  it("fails closed before showing a protected surface and unregisters listeners", () => {
    const window = new MockWindow();
    const onPolicyFailure = vi.fn();
    const registry = createWindowSurfaceRegistry({
      applyCaptureProtection: () => false,
      onPolicyFailure,
      platform: "win32",
    });
    registry.setStealthEnabled(true);
    registry.register(window as never, {
      role: "main",
      captureProtection: "stealth-only",
      failClosed: true,
    });

    expect(registry.prepareToShow(window as never)).toBe(false);
    expect(window.hide).toHaveBeenCalled();
    expect(onPolicyFailure).toHaveBeenCalledWith(window, "main");
    expect(registry.size).toBe(1);

    window.destroyed = true;
    window.emit("closed");
    expect(registry.size).toBe(0);
    expect(window.listeners.get("focus")?.size).toBe(0);
    expect(window.listeners.get("blur")?.size).toBe(0);
    expect(window.listeners.get("hide")?.size).toBe(0);
    expect(window.listeners.get("show")?.size).toBe(0);
  });

  it("applies capture protection without changing z-order during an opacity-shield show", () => {
    const applyCaptureProtection = vi.fn(() => true);
    const registry = createWindowSurfaceRegistry({
      applyCaptureProtection,
      platform: "win32",
    });
    const window = new MockWindow();
    registry.setStealthEnabled(true);
    registry.register(window as never, {
      role: "selection-overlay",
      captureProtection: "stealth-only",
      failClosed: true,
    });
    window.setAlwaysOnTop.mockClear();
    applyCaptureProtection.mockClear();

    expect(registry.prepareCaptureProtection(window as never)).toBe(true);

    expect(window.setAlwaysOnTop).not.toHaveBeenCalled();
    expect(applyCaptureProtection).toHaveBeenCalledWith(window, true);
  });

  it("does not reapply selection overlay HWND policy from the show event", () => {
    const applyCaptureProtection = vi.fn(() => true);
    const registry = createWindowSurfaceRegistry({
      applyCaptureProtection,
      platform: "win32",
    });
    const window = new MockWindow();
    registry.setStealthEnabled(true);
    registry.register(window as never, {
      role: "selection-overlay",
      captureProtection: "stealth-only",
      failClosed: true,
    });
    window.setAlwaysOnTop.mockClear();
    window.setFocusable.mockClear();
    applyCaptureProtection.mockClear();

    window.emit("show");

    expect(window.setAlwaysOnTop).not.toHaveBeenCalled();
    expect(window.setFocusable).not.toHaveBeenCalled();
    expect(applyCaptureProtection).not.toHaveBeenCalled();
    expect(registry.prepareCaptureProtection(window as never)).toBe(true);
    expect(applyCaptureProtection).toHaveBeenCalledWith(window, true);
  });

  it("keeps the macOS floating level so panels stay below the menu bar", () => {
    const registry = createWindowSurfaceRegistry({
      applyCaptureProtection: () => true,
      platform: "darwin",
    });
    const main = new MockWindow();
    registry.register(main as never, { role: "main", captureProtection: "stealth-only" });

    expect(main.setAlwaysOnTop).toHaveBeenCalledWith(true, "floating");
  });

  it("re-raises a visible Windows surface when another always-on-top window climbs above it", () => {
    vi.useFakeTimers();
    try {
      const registry = createWindowSurfaceRegistry({
        applyCaptureProtection: () => true,
        platform: "win32",
      });
      const main = new MockWindow();
      registry.register(main as never, { role: "main", captureProtection: "none" });
      main.visible = true;
      main.emit("show");
      main.moveTop.mockClear();
      main.setAlwaysOnTop.mockClear();

      vi.advanceTimersByTime(1_000);
      expect(main.moveTop).toHaveBeenCalledOnce();
      expect(main.setAlwaysOnTop).not.toHaveBeenCalled();

      main.alwaysOnTop = false;
      vi.advanceTimersByTime(1_000);
      expect(main.setAlwaysOnTop).toHaveBeenCalledWith(true, "screen-saver");

      main.visible = false;
      main.emit("hide");
      main.moveTop.mockClear();
      vi.advanceTimersByTime(1_000);
      expect(main.moveTop).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves the selection overlay out of the topmost keeper", () => {
    vi.useFakeTimers();
    try {
      const registry = createWindowSurfaceRegistry({
        applyCaptureProtection: () => true,
        platform: "win32",
      });
      const overlay = new MockWindow();
      registry.register(overlay as never, {
        role: "selection-overlay",
        captureProtection: "stealth-only",
        failClosed: true,
      });
      overlay.visible = true;
      overlay.moveTop.mockClear();

      vi.advanceTimersByTime(1_000);
      expect(overlay.moveTop).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-raises the surface immediately after a content resize", () => {
    const registry = createWindowSurfaceRegistry({
      applyCaptureProtection: () => true,
      platform: "win32",
    });
    const main = new MockWindow();
    registry.register(main as never, { role: "main", captureProtection: "none" });
    main.visible = true;
    main.moveTop.mockClear();

    main.emit("resize");
    expect(main.moveTop).toHaveBeenCalledOnce();
  });

  it("rejects duplicate registration for the same native window", () => {
    const registry = createWindowSurfaceRegistry({
      applyCaptureProtection: () => true,
      platform: "win32",
    });
    const window = new MockWindow();
    const descriptor = { role: "main" as const, captureProtection: "stealth-only" as const };
    registry.register(window as never, descriptor);

    expect(() => registry.register(window as never, descriptor)).toThrow(/already registered/);
  });
});
