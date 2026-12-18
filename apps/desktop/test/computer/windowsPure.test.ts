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
import { ComputerPlatformError } from "../../src/main/computer/ports/computerPlatformAdapter";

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
