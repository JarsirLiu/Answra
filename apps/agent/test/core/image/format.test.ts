import { describe, expect, it } from "vitest";
import { formatBytes, formatPixels } from "../../../src/core/image/format";

describe("image format helpers", () => {
  it("keeps one byte convention across tools and messages", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024 * 620)).toBe("620 KB");
    expect(formatBytes(1.5 * 1024 * 1024)).toBe("1.5 MB");
    expect(formatBytes(3_750_000)).toBe("3.58 MB");
    expect(formatBytes(20 * 1024 * 1024)).toBe("20 MB");
  });

  it("drops trailing decimals for round values only", () => {
    expect(formatBytes(8 * 1024 * 1024)).toBe("8 MB");
    expect(formatBytes(1024 * 1.0001)).toBe("1 KB");
  });

  it("formats pixel limits in megapixels", () => {
    expect(formatPixels(50_000_000)).toBe("50 兆");
    expect(formatPixels(1_000_000)).toBe("1 兆");
  });
});
