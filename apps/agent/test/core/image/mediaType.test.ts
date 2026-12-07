import { describe, expect, it } from "vitest";
import {
  IMAGE_MEDIA_TYPES,
  imageMediaTypeLabel,
  imageMediaTypeOf,
  isImageMediaType,
} from "../../../src/core/image/mediaType";

describe("image media types", () => {
  it("maps each probe format to its MIME type", () => {
    expect(imageMediaTypeOf("png")).toBe("image/png");
    expect(imageMediaTypeOf("jpeg")).toBe("image/jpeg");
    expect(imageMediaTypeOf("webp")).toBe("image/webp");
    expect(imageMediaTypeOf("gif")).toBe("image/gif");
  });

  it("labels every MIME type exactly once", () => {
    expect(IMAGE_MEDIA_TYPES.map(imageMediaTypeLabel)).toEqual(["PNG", "JPEG", "WebP", "GIF"]);
  });

  it("accepts only supported data URL types", () => {
    expect(isImageMediaType("image/webp")).toBe(true);
    expect(isImageMediaType("image/svg+xml")).toBe(false);
    expect(isImageMediaType("image/bmp")).toBe(false);
  });
});
