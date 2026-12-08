import { describe, expect, it } from "vitest";
import { wrapToLines } from "../../../src/tui/commands/paletteLayout";

describe("wrapToLines", () => {
  it("hard-wraps by display width and keeps the requested line count", () => {
    expect(wrapToLines("abcdef", 3, 2)).toEqual(["abc", "def"]);
    expect(wrapToLines("ab", 3, 2)).toEqual(["ab", ""]);
    expect(wrapToLines("", 3, 2)).toEqual(["", ""]);
  });

  it("counts wide characters as two columns", () => {
    expect(wrapToLines("你好世界", 4, 2)).toEqual(["你好", "世界"]);
    expect(wrapToLines("你好世界", 4, 1)).toEqual(["你…"]);
  });

  it("marks overflow on the last line instead of growing past the limit", () => {
    expect(wrapToLines("abcdefg", 3, 2)).toEqual(["abc", "de…"]);
  });
});
