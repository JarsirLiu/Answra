import { describe, expect, it } from "vitest";
import {
  fitWithinMaxEdge,
  normalizedRegionToDisplayPixels,
  screenshotPointToPhysical,
} from "../../src/main/computer/geometry";

describe("computer geometry", () => {
  it("maps screenshot pixel endpoints and center to physical display pixels", () => {
    const bounds = { x: -1_920, y: 100, width: 1_921, height: 1_201 };
    const screenshot = { width: 1_280, height: 800 };
    expect(screenshotPointToPhysical({ x: 0, y: 0 }, screenshot, bounds)).toEqual({
      x: -1_920,
      y: 100,
    });
    expect(screenshotPointToPhysical({ x: 1_279, y: 799 }, screenshot, bounds)).toEqual({
      x: 0,
      y: 1_300,
    });
    expect(screenshotPointToPhysical({ x: 640, y: 400 }, screenshot, bounds)).toEqual({
      x: -959,
      y: 701,
    });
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
