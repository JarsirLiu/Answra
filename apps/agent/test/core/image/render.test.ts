import { describe, expect, it } from "vitest";
import { probeImage } from "../../../src/core/image/probe";
import { renderImageForModel } from "../../../src/core/image/render";
import { decodeImage, encodeJpeg, freeImage } from "../../../src/core/image/transform";
import { pngBytes, withJpegOrientation } from "./fixtures";

describe("renderImageForModel", () => {
  it("scales to the edge limit and reports both source and output sizes", async () => {
    const rendered = await renderImageForModel(pngBytes({ width: 2_400, height: 1_200 }), {
      format: "png",
      preferPng: true,
      maxEdge: 2_000,
    });

    expect(rendered).toMatchObject({
      mediaType: "image/png",
      sourceWidth: 2_400,
      sourceHeight: 1_200,
      width: 2_000,
      height: 1_000,
    });
    expect(probeImage(rendered.bytes)).toMatchObject({ width: 2_000, height: 1_000 });
  });

  it("applies EXIF orientation before reporting the source size", async () => {
    const source = await decodeImage(pngBytes({ width: 40, height: 20 }));
    const jpeg = withJpegOrientation(encodeJpeg(source, 90), 6);
    freeImage(source);

    const rendered = await renderImageForModel(jpeg, {
      format: "jpeg",
      preferPng: false,
      maxEdge: 2_000,
    });

    // orientation 6 交换宽高；字节与 source 尺寸必须一致。
    expect(rendered).toMatchObject({
      mediaType: "image/jpeg",
      sourceWidth: 20,
      sourceHeight: 40,
      width: 20,
      height: 40,
    });
    expect(probeImage(rendered.bytes)).toMatchObject({ width: 20, height: 40 });
  });

  it("crops in display space before orienting and reports the full oriented size", async () => {
    const rendered = await renderImageForModel(pngBytes({ width: 400, height: 200 }), {
      format: "png",
      preferPng: true,
      maxEdge: 2_000,
      crop: { x: 100, y: 50, width: 50, height: 50 },
    });

    expect(rendered).toMatchObject({
      sourceWidth: 400,
      sourceHeight: 200,
      width: 50,
      height: 50,
    });
    expect(probeImage(rendered.bytes)).toMatchObject({ width: 50, height: 50 });
  });

  it("enlarges a small crop toward the legibility target", async () => {
    const rendered = await renderImageForModel(pngBytes({ width: 2_000, height: 1_000 }), {
      format: "png",
      preferPng: true,
      maxEdge: 2_000,
      crop: { x: 100, y: 100, width: 100, height: 100 },
      upscaleTo: 1_024,
    });

    expect(rendered).toMatchObject({ width: 1_024, height: 1_024 });
  });
});
