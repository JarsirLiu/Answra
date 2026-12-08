import { describe, expect, it } from "vitest";
import { boundToolOutput, TOOL_OUTPUT_MAX_BYTES } from "../../../src/core/tool/outputBound";

function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

describe("boundToolOutput", () => {
  it("returns text that fits the budget unchanged", () => {
    expect(boundToolOutput("hello\nworld")).toBe("hello\nworld");
  });

  it("keeps text exactly at the budget unchanged", () => {
    const text = "x".repeat(TOOL_OUTPUT_MAX_BYTES);

    expect(boundToolOutput(text)).toBe(text);
  });

  it("keeps the head and tail with a middle marker over the budget", () => {
    const text = `HEAD\n${"x".repeat(TOOL_OUTPUT_MAX_BYTES)}\nTAIL`;
    const bounded = boundToolOutput(text);

    expect(bounded.startsWith("HEAD")).toBe(true);
    expect(bounded.endsWith("TAIL")).toBe(true);
    expect(bounded).toContain("输出过长");
    expect(bounded).toContain("3 行");
    expect(byteLength(bounded)).toBeLessThanOrEqual(TOOL_OUTPUT_MAX_BYTES);
  });

  it("cuts CJK text on a character boundary without replacement characters", () => {
    const bounded = boundToolOutput("中".repeat(20_000));

    expect(bounded).not.toContain("\uFFFD");
    expect(byteLength(bounded)).toBeLessThanOrEqual(TOOL_OUTPUT_MAX_BYTES);
    expect(bounded).toContain("输出过长");
  });

  it("is deterministic for identical input", () => {
    const text = "line\n".repeat(20_000);

    expect(boundToolOutput(text)).toBe(boundToolOutput(text));
  });

  it("keeps a multi-byte tail intact", () => {
    const bounded = boundToolOutput(`${"x".repeat(TOOL_OUTPUT_MAX_BYTES)}中`);

    expect(bounded.endsWith("中")).toBe(true);
    expect(bounded).not.toContain("\uFFFD");
    expect(byteLength(bounded)).toBeLessThanOrEqual(TOOL_OUTPUT_MAX_BYTES);
  });
});
