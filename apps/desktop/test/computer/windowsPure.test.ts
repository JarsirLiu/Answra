import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => [] },
  desktopCapturer: { getSources: async () => [] },
  screen: {
    dipToScreenRect: () => ({ x: 0, y: 0, width: 0, height: 0 }),
    getAllDisplays: () => [],
    getPrimaryDisplay: () => ({ id: 1 }),
  },
}));

import { UnsupportedComputerPlatformAdapter } from "../../src/main/computer/platform/unsupportedAdapter";
import {
  isPathLikeTarget,
  validateLaunchRequest,
} from "../../src/main/computer/platform/windows/appLauncher";
import {
  absoluteMouseCoordinate,
  buildScrollWheelEvents,
  computeTypeTextDelayMs,
  MOUSEEVENTF_HWHEEL,
  MOUSEEVENTF_WHEEL,
  WINDOWS_TYPE_MAX_DURATION_MS,
  WINDOWS_TYPE_UNIT_DELAY_MS,
} from "../../src/main/computer/platform/windows/inputInjection";
import {
  clampCaptureRegion,
  physicalBoundsForDisplay,
  scaleCaptureRegionToImage,
} from "../../src/main/computer/platform/windows/screenCapture";
import {
  fileTimeToDecimal,
  rectToBounds,
  resolveWindowProcessId,
  shouldIncludeWindow,
  UWP_FRAME_WINDOW_CLASS,
  type WindowCandidateFacts,
} from "../../src/main/computer/platform/windows/windowQuery";
import { ComputerPlatformError } from "../../src/main/computer/ports/computerPlatformAdapter";

function facts(overrides: Partial<WindowCandidateFacts> = {}): WindowCandidateFacts {
  return {
    isVisible: true,
    isMinimized: false,
    isCloaked: false,
    isToolWindow: false,
    title: "Notepad",
    bounds: { x: 0, y: 0, width: 800, height: 400 },
    isForeground: false,
    ...overrides,
  };
}

describe("Windows window filtering", () => {
  it("keeps visible titled windows including minimized ones, and drops hidden, cloaked or tool windows", () => {
    expect(shouldIncludeWindow(facts())).toBe(true);
    expect(shouldIncludeWindow(facts({ isMinimized: true }))).toBe(true);
    expect(shouldIncludeWindow(facts({ isVisible: false }))).toBe(false);
    expect(shouldIncludeWindow(facts({ isCloaked: true }))).toBe(false);
    expect(shouldIncludeWindow(facts({ isToolWindow: true }))).toBe(false);
    expect(shouldIncludeWindow(facts({ title: "   " }))).toBe(false);
    expect(shouldIncludeWindow(facts({ title: "   ", isForeground: true }))).toBe(true);
    expect(shouldIncludeWindow(facts({ bounds: { x: 0, y: 0, width: 1, height: 10 } }))).toBe(
      false,
    );
  });

  it("converts Win32 rects into bounds and rejects empty ones", () => {
    expect(rectToBounds({ left: -10, top: 20, right: 190, bottom: 120 })).toEqual({
      x: -10,
      y: 20,
      width: 200,
      height: 100,
    });
    expect(rectToBounds({ left: 10, top: 10, right: 10, bottom: 20 })).toBeNull();
    expect(rectToBounds({ left: 10, top: 20, right: 30, bottom: 10 })).toBeNull();
  });
});

describe("Windows launcher validation", () => {
  it("trims targets, copies args and recognizes path-like targets", () => {
    expect(validateLaunchRequest("  notepad.exe  ", ["a.txt"])).toEqual({
      target: "notepad.exe",
      args: ["a.txt"],
    });
    expect(validateLaunchRequest("notepad.exe")).toEqual({ target: "notepad.exe", args: [] });
    expect(isPathLikeTarget("notepad.exe")).toBe(false);
    expect(isPathLikeTarget("C:\\Windows\\notepad.exe")).toBe(true);
    expect(isPathLikeTarget("tools\\app.exe")).toBe(true);
    expect(isPathLikeTarget("./app")).toBe(true);
  });

  it("rejects empty, control-character and oversized requests", () => {
    const expectLaunchFailed = (fn: () => unknown): void => {
      try {
        fn();
      } catch (error) {
        expect(error).toBeInstanceOf(ComputerPlatformError);
        expect((error as ComputerPlatformError).code).toBe("launch-failed");
        return;
      }
      throw new Error("expected launch-failed");
    };
    expectLaunchFailed(() => validateLaunchRequest("   "));
    expectLaunchFailed(() => validateLaunchRequest("a\nb"));
    expectLaunchFailed(() => validateLaunchRequest("a", ["x\0y"]));
    expectLaunchFailed(() => validateLaunchRequest("a", Array(17).fill("x")));
    expectLaunchFailed(() => validateLaunchRequest("a", ["x".repeat(513)]));
    expectLaunchFailed(() => validateLaunchRequest("x".repeat(1_025)));
  });
});

describe("Windows display/input pure helpers", () => {
  it("uses converted physical bounds first and falls back to DPI scaling", () => {
    expect(
      physicalBoundsForDisplay({ x: -1_920, y: 0, width: 1_920, height: 1_080 }, 1.5, {
        x: -2_880,
        y: 0,
        width: 2_880,
        height: 1_620,
      }),
    ).toEqual({ x: -2_880, y: 0, width: 2_880, height: 1_620 });
    expect(physicalBoundsForDisplay({ x: -1_920, y: 0, width: 1_920, height: 1_080 }, 1.5)).toEqual(
      { x: -2_880, y: 0, width: 2_880, height: 1_620 },
    );
  });

  it("clamps capture crop rectangles to the captured image bounds", () => {
    expect(clampCaptureRegion({ x: 10, y: 20, width: 100, height: 50 }, 500, 400)).toEqual({
      x: 10,
      y: 20,
      width: 100,
      height: 50,
    });
    expect(clampCaptureRegion({ x: -10, y: -5, width: 50, height: 50 }, 100, 80)).toEqual({
      x: 0,
      y: 0,
      width: 50,
      height: 50,
    });
    expect(clampCaptureRegion({ x: 95, y: 75, width: 50, height: 50 }, 100, 80)).toEqual({
      x: 95,
      y: 75,
      width: 5,
      height: 5,
    });
    expect(clampCaptureRegion({ x: 500, y: 400, width: 10, height: 10 }, 100, 80)).toEqual({
      x: 99,
      y: 79,
      width: 1,
      height: 1,
    });
  });

  it("scales display-pixel crops to the actual thumbnail dimensions before clamping", () => {
    expect(
      scaleCaptureRegionToImage(
        { x: 960, y: 540, width: 480, height: 270 },
        1_920,
        1_080,
        960,
        540,
      ),
    ).toEqual({ x: 480, y: 270, width: 240, height: 135 });
  });

  it("normalizes physical points into the SendInput virtual-desktop range", () => {
    const metrics = { x: -1_920, y: -100, width: 3_840, height: 2_160 };
    expect(absoluteMouseCoordinate({ x: -1_920, y: -100 }, metrics)).toEqual({
      dx: 0,
      dy: 0,
    });
    expect(absoluteMouseCoordinate({ x: 1_919, y: 2_059 }, metrics)).toEqual({
      dx: 65_535,
      dy: 65_535,
    });
    expect(absoluteMouseCoordinate({ x: 0, y: 0 }, metrics)).toEqual({
      dx: Math.round((1_920 * 65_535) / 3_839),
      dy: Math.round((100 * 65_535) / 2_159),
    });
  });

  it("maps shared wheel deltas to Win32 flags and vertical sign convention", () => {
    expect(MOUSEEVENTF_HWHEEL).toBe(0x1000);
    expect(buildScrollWheelEvents(120, 120)).toEqual([
      { mouseData: 120, flags: MOUSEEVENTF_HWHEEL },
      { mouseData: -120, flags: MOUSEEVENTF_WHEEL },
    ]);
    expect(buildScrollWheelEvents(undefined, -240)).toEqual([
      { mouseData: 240, flags: MOUSEEVENTF_WHEEL },
    ]);
    expect(() => buildScrollWheelEvents(undefined, 100)).toThrow(ComputerPlatformError);
    expect(() => buildScrollWheelEvents(undefined, 0)).toThrow("滚动增量为 0");
  });

  it("caps per-unit typing pacing under the duration budget", () => {
    expect(computeTypeTextDelayMs(1)).toBe(0);
    expect(computeTypeTextDelayMs(10)).toBe(WINDOWS_TYPE_UNIT_DELAY_MS);
    expect(computeTypeTextDelayMs(4_096)).toBe(Math.floor(WINDOWS_TYPE_MAX_DURATION_MS / 4_095));
    expect(computeTypeTextDelayMs(4_096) * 4_095).toBeLessThanOrEqual(WINDOWS_TYPE_MAX_DURATION_MS);
    expect(computeTypeTextDelayMs(10, { unitDelayMs: 0 })).toBe(0);
  });
});

describe("Windows window process attribution and identity", () => {
  it("attributes UWP frame windows through CoreWindow and fails closed without it", () => {
    expect(
      resolveWindowProcessId({
        className: "Notepad",
        frameProcessId: 42,
        hostedProcessId: null,
      }),
    ).toBe(42);
    expect(
      resolveWindowProcessId({
        className: UWP_FRAME_WINDOW_CLASS,
        frameProcessId: 100,
        hostedProcessId: 200,
      }),
    ).toBe(200);
    expect(
      resolveWindowProcessId({
        className: UWP_FRAME_WINDOW_CLASS,
        frameProcessId: 100,
        hostedProcessId: null,
      }),
    ).toBeNull();
    expect(
      resolveWindowProcessId({
        className: null,
        frameProcessId: 42,
        hostedProcessId: null,
      }),
    ).toBeNull();
  });

  it("converts FILETIME halves into an exact decimal creation time", () => {
    const low = 0x89ab_cdef;
    const high = 0x01d9_1234;
    expect(fileTimeToDecimal({ low, high })).toBe(((BigInt(high) << 32n) | BigInt(low)).toString());
    expect(fileTimeToDecimal({ low: 0, high: 0 })).toBeNull();
  });
});

describe("Unsupported platform adapter", () => {
  it("fails explicitly with unsupported-platform without touching OS APIs", async () => {
    const adapter = new UnsupportedComputerPlatformAdapter("linux");
    expect(() => adapter.listDisplays()).toThrowError(ComputerPlatformError);
    try {
      adapter.listDisplays();
    } catch (error) {
      expect((error as ComputerPlatformError).code).toBe("unsupported-platform");
    }
    await expect(
      adapter.captureDisplay(
        {
          nativeId: "d1",
          isPrimary: true,
          bounds: { x: 1, y: 1, width: 1, height: 1 },
          scaleFactor: 1,
        },
        { maxEdge: 100, quality: 50 },
      ),
    ).rejects.toMatchObject({ code: "unsupported-platform" });
    await expect(adapter.launchApp("x")).rejects.toMatchObject({ code: "unsupported-platform" });
    await expect(adapter.typeText("x")).rejects.toMatchObject({ code: "unsupported-platform" });
    expect(() => adapter.releaseInputs()).not.toThrow();
  });
});
