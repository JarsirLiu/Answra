import { describe, expect, it } from "vitest";
import { jpegOrientation } from "../../../src/core/image/exif";
import { jpegBytes, jpegWithOrientation } from "./fixtures";

describe("jpegOrientation", () => {
  it("reads the orientation tag in little-endian TIFF", () => {
    expect(jpegOrientation(jpegWithOrientation(6))).toBe(6);
  });

  it("reads the orientation tag in big-endian TIFF", () => {
    expect(jpegOrientation(jpegWithOrientation(8, false))).toBe(8);
  });

  it("defaults to 1 without EXIF", () => {
    expect(jpegOrientation(jpegBytes(10, 10))).toBe(1);
  });

  it("ignores out-of-range orientation values", () => {
    expect(jpegOrientation(jpegWithOrientation(0))).toBe(1);
    expect(jpegOrientation(jpegWithOrientation(9))).toBe(1);
  });
});
