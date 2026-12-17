import { describe, expect, it } from "vitest";
import {
  fitWithinMaxEdge,
  normalizedPointToPhysical,
  normalizedRegionToDisplayPixels,
  selectDisplayForBounds,
} from "../../src/main/computer/geometry";
import type { PlatformDisplay } from "../../src/main/computer/ports/computerPlatformAdapter";

function display(
  nativeId: string,
  bounds: { x: number; y: number; width: number; height: number },
  isPrimary = false,
): PlatformDisplay {
  return { nativeId, isPrimary, bounds, scaleFactor: 1 };
}

describe("computer geometry", () => {
  it("maps normalized 0-1000 coordinates to inclusive physical pixel bounds", () => {
    const bounds = { x: 100, y: -50, width: 1_920, height: 1_080 };
    expect(normalizedPointToPhysical({ x: 0, y: 0 }, bounds)).toEqual({ x: 100, y: -50 });
    expect(normalizedPointToPhysical({ x: 1_000, y: 1_000 }, bounds)).toEqual({
      x: 100 + 1_919,
      y: -50 + 1_079,
    });
    expect(normalizedPointToPhysical({ x: 500, y: 500 }, bounds)).toEqual({
      x: 100 + 960,
      y: -50 + 540,
    });
    expect(normalizedPointToPhysical({ x: -50, y: 2_000 }, bounds)).toEqual({
      x: 100,
      y: -50 + 1_079,
    });
  });

  it("selects the display with the largest window intersection or the nearest center", () => {
    const left = display("left", { x: 0, y: 0, width: 1_000, height: 1_000 }, true);
    const right = display("right", { x: 1_000, y: 0, width: 1_000, height: 1_000 });
    const displays = [left, right];

    expect(selectDisplayForBounds(displays, null)?.nativeId).toBe("left");
    expect(
      selectDisplayForBounds(displays, { x: 900, y: 0, width: 500, height: 100 })?.nativeId,
    ).toBe("right");
    expect(
      selectDisplayForBounds(displays, { x: 0, y: 0, width: 600, height: 100 })?.nativeId,
    ).toBe("left");
    expect(
      selectDisplayForBounds(displays, { x: 3_000, y: 0, width: 100, height: 100 })?.nativeId,
    ).toBe("right");
    expect(selectDisplayForBounds([], null)).toBeUndefined();
  });

  it("uses the primary display fallback when bounds are absent and no display is primary", () => {
    const a = display("a", { x: 0, y: 0, width: 100, height: 100 });
    const b = display("b", { x: 100, y: 0, width: 100, height: 100 });
    expect(selectDisplayForBounds([a, b], null)?.nativeId).toBe("a");
  });

  it("maps a normalized observation region to a relative physical crop rectangle", () => {
    const bounds = { x: 100, y: -50, width: 1_920, height: 1_080 };
    expect(
      normalizedRegionToDisplayPixels({ x: 250, y: 250, width: 500, height: 500 }, bounds),
    ).toEqual({ x: 480, y: 270, width: 960, height: 540 });
    expect(
      normalizedRegionToDisplayPixels({ x: 0, y: 0, width: 1_000, height: 1_000 }, bounds),
    ).toEqual({ x: 0, y: 0, width: 1_920, height: 1_080 });
    expect(
      normalizedRegionToDisplayPixels({ x: 999, y: 999, width: 1, height: 1 }, bounds),
    ).toEqual({ x: 1_918, y: 1_079, width: 2, height: 1 });
  });

  it("fits screenshots within maxEdge while preserving aspect ratio", () => {
    expect(fitWithinMaxEdge(800, 600, 1_280)).toEqual({ width: 800, height: 600 });
    expect(fitWithinMaxEdge(1_920, 1_080, 1_280)).toEqual({ width: 1_280, height: 720 });
    expect(fitWithinMaxEdge(1_080, 1_920, 256)).toEqual({ width: 144, height: 256 });
    expect(fitWithinMaxEdge(0, 0, 0)).toEqual({ width: 1, height: 1 });
  });
});
