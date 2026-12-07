import { describe, expect, it } from "vitest";
import type { PhotonImageHandle } from "../../../src/core/image/photon";
import { probeImage } from "../../../src/core/image/probe";
import {
  applyOrientation,
  cropImage,
  decodeImage,
  encodeJpeg,
  encodePng,
  freeImage,
  imageSize,
  mapOrientedRect,
  orientedImageSize,
  resizeToFit,
} from "../../../src/core/image/transform";
import { pngBytes } from "./fixtures";

/** 用红/绿通道编码源坐标，便于断言方向变换后像素来自哪里。 */
function marker(x: number, y: number) {
  return { r: x * 10, g: y * 10, b: 1, a: 255 };
}

function pixelsOf(image: PhotonImageHandle) {
  return image.get_raw_pixels();
}

describe("image transform", () => {
  it("decodes, resizes and re-encodes through photon wasm", async () => {
    const decoded = await decodeImage(pngBytes({ width: 40, height: 20 }));
    const resized = await resizeToFit(decoded, 10);
    expect(imageSize(resized)).toEqual({ width: 10, height: 5 });
    const probe = probeImage(encodePng(resized));
    expect(probe).toMatchObject({ format: "png", width: 10, height: 5 });
    freeImage(resized);
  });

  it("keeps the original instance when already within the edge limit", async () => {
    const decoded = await decodeImage(pngBytes({ width: 10, height: 10 }));
    expect(await resizeToFit(decoded, 10)).toBe(decoded);
    freeImage(decoded);
  });

  it("encodes JPEG copies that survive image release", async () => {
    const decoded = await decodeImage(pngBytes({ width: 16, height: 16 }));
    const jpeg = encodeJpeg(decoded, 80);
    freeImage(decoded);
    expect(probeImage(jpeg)).toMatchObject({ format: "jpeg", width: 16, height: 16 });
  });

  it("rotates pixels for EXIF orientation 6 without resampling", async () => {
    const decoded = await decodeImage(
      pngBytes({ width: 4, height: 2, pixel: (x, y) => marker(x, y) }),
    );
    const rotated = await applyOrientation(decoded, 6);
    expect(imageSize(rotated)).toEqual({ width: 2, height: 4 });
    const pixels = pixelsOf(rotated);
    // orientation 6：目标 (x,y) 来自源 (y, height-1-x)
    expect(Array.from(pixels.subarray(0, 4))).toEqual([0, 10, 1, 255]);
    expect(Array.from(pixels.subarray((3 * 2 + 1) * 4, (3 * 2 + 1) * 4 + 4))).toEqual([
      30, 0, 1, 255,
    ]);
    freeImage(rotated);
  });

  it("reports the display size for every orientation", () => {
    expect(orientedImageSize({ width: 40, height: 20 }, 1)).toEqual({ width: 40, height: 20 });
    for (const orientation of [5, 6, 7, 8]) {
      expect(orientedImageSize({ width: 40, height: 20 }, orientation)).toEqual({
        width: 20,
        height: 40,
      });
    }
  });

  it("crops in display space identically before or after orientation", async () => {
    const stored = { width: 6, height: 4 };
    const rect = { x: 1, y: 1, width: 3, height: 2 };
    const source = () =>
      pngBytes({ width: stored.width, height: stored.height, pixel: (x, y) => marker(x, y) });

    for (let orientation = 1; orientation <= 8; orientation += 1) {
      const display = await cropImage(
        await applyOrientation(await decodeImage(source()), orientation),
        rect,
      );
      const cropped = await cropImage(
        await decodeImage(source()),
        mapOrientedRect(rect, orientation, stored),
      );
      const preOriented = await applyOrientation(cropped, orientation);

      expect(imageSize(preOriented)).toEqual(imageSize(display));
      expect(Array.from(pixelsOf(preOriented))).toEqual(Array.from(pixelsOf(display)));
      freeImage(display);
      freeImage(preOriented);
    }
  });
});
