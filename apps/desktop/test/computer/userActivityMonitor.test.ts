import { describe, expect, it } from "vitest";
import {
  createWindowsUserActivityMonitor,
  isUserKeyDown,
  isUserMouseActivity,
  type WindowsUserActivityHookAdapter,
} from "../../src/main/computer/platform/windows/userActivityMonitor";

describe("Windows user activity event filtering", () => {
  it("reports real mouse movement, buttons and wheel without treating injected input as user activity", () => {
    expect(isUserMouseActivity(0x0200n, 0)).toBe(true);
    expect(isUserMouseActivity(0x020an, 0)).toBe(true);
    expect(isUserMouseActivity(0x020en, 0)).toBe(true);
    expect(isUserMouseActivity(0x0201n, 1)).toBe(false);
    expect(isUserMouseActivity(0x0400n, 0)).toBe(false);
  });

  it("reports real key-down events and ignores injected key events and key-up", () => {
    expect(isUserKeyDown(0x0100n, 0)).toBe(true);
    expect(isUserKeyDown(0x0104n, 0)).toBe(true);
    expect(isUserKeyDown(0x0100n, 0x10)).toBe(false);
    expect(isUserKeyDown(0x0101n, 0)).toBe(false);
  });

  it("removes the mouse hook if keyboard-hook setup fails", () => {
    let mouseDisposed = 0;
    const hooks: WindowsUserActivityHookAdapter = {
      listenMouse: () => () => {
        mouseDisposed += 1;
        return true;
      },
      listenKeyboard: () => {
        throw new Error("keyboard hook unavailable");
      },
    };

    expect(() => createWindowsUserActivityMonitor(() => {}, { hooks })).toThrow(
      "keyboard hook unavailable",
    );
    expect(mouseDisposed).toBe(1);
  });

  it("clears only for user input, coalesces hook bursts and disposes both hooks idempotently", () => {
    let mouseListener: ((message: bigint, flags: number) => void) | undefined;
    let keyboardListener: ((message: bigint, flags: number) => void) | undefined;
    let mouseDisposed = 0;
    let keyboardDisposed = 0;
    const queued: Array<() => void> = [];
    let activities = 0;
    const hooks: WindowsUserActivityHookAdapter = {
      listenMouse: (listener) => {
        mouseListener = listener;
        return () => {
          mouseDisposed += 1;
          return true;
        };
      },
      listenKeyboard: (listener) => {
        keyboardListener = listener;
        return () => {
          keyboardDisposed += 1;
          return true;
        };
      },
    };
    const monitor = createWindowsUserActivityMonitor(
      () => {
        activities += 1;
      },
      { hooks, enqueue: (callback) => queued.push(callback) },
    );

    mouseListener?.(0x020an, 1);
    keyboardListener?.(0x0100n, 0x10);
    expect(queued).toHaveLength(0);

    mouseListener?.(0x020an, 0);
    keyboardListener?.(0x0100n, 0);
    expect(queued).toHaveLength(1);
    queued.shift()?.();
    expect(activities).toBe(1);

    expect(monitor.dispose()).toBe(true);
    expect(monitor.dispose()).toBe(true);
    expect(mouseDisposed).toBe(1);
    expect(keyboardDisposed).toBe(1);

    mouseListener?.(0x0200n, 0);
    expect(queued).toHaveLength(0);
  });
});
