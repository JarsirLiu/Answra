import { describe, expect, it } from "vitest";
import { probeImage } from "../../../src/core/image/probe";
import { gifBytes, jpegBytes, pngBytes, webpVp8l, webpVp8x } from "./fixtures";

describe("probeImage", () => {
  it("reads PNG size and alpha from IHDR", () => {
    const probe = probeImage(pngBytes({ width: 320, height: 180 }));
    expect(probe).toEqual({
      format: "png",
      width: 320,
      height: 180,
      animated: false,
      hasAlpha: true,
    });
  });

  it("treats RGB PNG as opaque", () => {
    expect(probeImage(pngBytes({ width: 8, height: 4, alpha: false }))?.hasAlpha).toBe(false);
  });

  it("detects APNG through the acTL chunk", () => {
    expect(probeImage(pngBytes({ width: 8, height: 4, animated: true }))?.animated).toBe(true);
  });

  it("reads JPEG size from SOF", () => {
    expect(probeImage(jpegBytes(1280, 720))).toEqual({
      format: "jpeg",
      width: 1280,
      height: 720,
      animated: false,
      hasAlpha: false,
    });
  });

  it("reads WebP VP8X canvas, alpha and animation flags", () => {
    expect(
      probeImage(webpVp8x({ width: 3000, height: 1500, animated: true, alpha: true })),
    ).toEqual({ format: "webp", width: 3000, height: 1500, animated: true, hasAlpha: true });
  });

  it("reads WebP VP8L packed dimensions", () => {
    expect(probeImage(webpVp8l({ width: 640, height: 480, alpha: true }))).toEqual({
      format: "webp",
      width: 640,
      height: 480,
      animated: false,
      hasAlpha: true,
    });
  });

  it("counts GIF frames", () => {
    expect(probeImage(gifBytes({ width: 64, height: 32 }))?.animated).toBe(false);
    expect(probeImage(gifBytes({ width: 64, height: 32, frames: 3 }))?.animated).toBe(true);
  });

  it("returns undefined for unsupported bytes", () => {
    expect(probeImage(Uint8Array.of(0x42, 0x4d, 0, 0))).toBeUndefined();
    expect(probeImage(new Uint8Array(0))).toBeUndefined();
  });
});
