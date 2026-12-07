import { describe, expect, it } from "vitest";
import { normalizeImages } from "../../../src/core/model/imageNormalize";
import { prepareModelRequest, validateModelRequest } from "../../../src/core/model/requestContent";
import { gifBytes, pngBytes, toDataUrl } from "../image/fixtures";

function image(name: string, mediaType: string, bytes: Uint8Array) {
  return { name, dataUrl: toDataUrl(mediaType, bytes) };
}

/** 把 IHDR 的宽高改大，用来模拟像素炸弹；CRC 不校验，解析只看字段。 */
function withDeclaredSize(bytes: Uint8Array, width: number, height: number): Uint8Array {
  const copy = new Uint8Array(bytes);
  const view = new DataView(copy.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return copy;
}

describe("normalizeImages", () => {
  it("returns an empty list unchanged", async () => {
    expect(await normalizeImages([])).toEqual([]);
  });

  it("passes through images already within both budgets", async () => {
    const source = image("small.png", "image/png", pngBytes({ width: 320, height: 180 }));
    expect(await normalizeImages([source])).toEqual([source]);
  });

  it("passes through animated GIFs under the byte budget", async () => {
    const source = image("loop.gif", "image/gif", gifBytes({ width: 64, height: 32, frames: 2 }));
    expect(await normalizeImages([source])).toEqual([source]);
  });

  it("rejects animated GIFs over the byte budget instead of dropping frames", async () => {
    const source = image(
      "big.gif",
      "image/gif",
      gifBytes({ width: 64, height: 32, frames: 2, payloadBytes: 4_000_000 }),
    );
    await expect(normalizeImages([source])).rejects.toThrow("动图不能超过");
  });

  it("rejects images above the source pixel limit before decoding", async () => {
    const source = image(
      "bomb.png",
      "image/png",
      withDeclaredSize(pngBytes({ width: 8, height: 8 }), 8000, 8000),
    );
    await expect(normalizeImages([source])).rejects.toThrow("请先裁剪");
  });

  it("rejects unsupported formats", async () => {
    const source = image("bitmap.bmp", "image/bmp", Uint8Array.of(0x42, 0x4d, 0, 0));
    await expect(normalizeImages([source])).rejects.toThrow("图片格式仅支持");
  });

  it("shrinks an oversized edge and re-encodes it", async () => {
    const source = image("long.png", "image/png", pngBytes({ width: 2_500, height: 10 }));
    const [normalized] = await normalizeImages([source]);
    expect(normalized?.name).toBe("long.png");
    expect(normalized?.dataUrl).not.toBe(source.dataUrl);
    const base64 = normalized?.dataUrl.split(",")[1] ?? "";
    const decoded = Buffer.from(base64, "base64");
    expect(decoded.byteLength).toBeLessThanOrEqual(3_750_000);
    expect(normalized?.dataUrl.startsWith("data:image/")).toBe(true);
  });
});

describe("prepareModelRequest", () => {
  it("keeps text and returns normalized images", async () => {
    const request = {
      text: "看看这张图",
      images: [image("small.png", "image/png", pngBytes({ width: 32, height: 32 }))],
    };
    const prepared = await prepareModelRequest(request);
    expect(prepared.text).toBe("看看这张图");
    expect(prepared.images).toEqual(request.images);
    expect(() => validateModelRequest(prepared)).not.toThrow();
  });

  it("rejects an oversized text before touching images", async () => {
    const request = {
      text: "x".repeat(32_001),
      images: [image("small.png", "image/png", pngBytes({ width: 32, height: 32 }))],
    };
    await expect(prepareModelRequest(request)).rejects.toThrow("消息内容无效或过长");
  });
});
