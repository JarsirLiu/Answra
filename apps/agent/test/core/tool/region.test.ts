import { describe, expect, it } from "vitest";
import { resolveImageRegion } from "../../../src/core/tool/builtin/read/image/region";

const SIZE = { width: 1_000, height: 800 };

describe("resolveImageRegion", () => {
  it("normalizes reversed corners and truncates fractional coordinates", () => {
    expect(
      resolveImageRegion({ region: [500.9, 400.2, 100.1, 100.5], pad: 0, size: SIZE }),
    ).toEqual({ x: 100, y: 100, width: 400, height: 300 });
  });

  it("expands by the default 20 percent of the region size", () => {
    expect(resolveImageRegion({ region: [100, 100, 200, 200], size: SIZE })).toEqual({
      x: 80,
      y: 80,
      width: 140,
      height: 140,
    });
  });

  it("clamps padding to the image bounds", () => {
    expect(resolveImageRegion({ region: [0, 0, 10, 10], pad: 100, size: SIZE })).toEqual({
      x: 0,
      y: 0,
      width: 20,
      height: 20,
    });
    expect(resolveImageRegion({ region: [990, 790, 1_000, 800], pad: 100, size: SIZE })).toEqual({
      x: 980,
      y: 780,
      width: 20,
      height: 20,
    });
  });

  it("treats padding above 100 as 100 and negative as 0", () => {
    const max = resolveImageRegion({ region: [100, 100, 200, 200], pad: 500, size: SIZE });
    const none = resolveImageRegion({ region: [100, 100, 200, 200], pad: -10, size: SIZE });
    expect(max).toEqual(resolveImageRegion({ region: [100, 100, 200, 200], pad: 100, size: SIZE }));
    expect(none).toEqual({ x: 100, y: 100, width: 100, height: 100 });
  });

  it("rejects a region outside the image or with no area", () => {
    expect(() =>
      resolveImageRegion({ region: [1_200, 900, 1_300, 1_000], pad: 0, size: SIZE }),
    ).toThrow("裁剪区域为空");
    expect(() => resolveImageRegion({ region: [100, 100], size: SIZE })).toThrow("region 必须是");
    expect(() => resolveImageRegion({ region: [0, 0, Number.NaN, 10], size: SIZE })).toThrow(
      "有限数值",
    );
  });
});
