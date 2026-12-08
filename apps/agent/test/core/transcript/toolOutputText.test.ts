import { describe, expect, it } from "vitest";
import { TOOL_OUTPUT_MAX_BYTES } from "../../../src/core/tool/outputBound";
import {
  boundedToolOutputText,
  stringifyToolOutput,
} from "../../../src/core/transcript/toolOutputText";

describe("tool output text", () => {
  it("serializes strings and structured output", () => {
    expect(stringifyToolOutput("hello")).toBe("hello");
    expect(stringifyToolOutput({ value: 1 })).toBe('{"value":1}');
    expect(stringifyToolOutput(undefined)).toBe("工具执行完成，但没有返回结果。");
  });

  it("falls back to String for outputs without a JSON representation", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    expect(stringifyToolOutput(circular)).toBe("[object Object]");
  });

  it("bounds legacy output with the same budget as the executor", () => {
    const bounded = boundedToolOutputText("x".repeat(TOOL_OUTPUT_MAX_BYTES * 2));

    expect(bounded).toContain("输出过长");
    expect(Buffer.byteLength(bounded, "utf8")).toBeLessThanOrEqual(TOOL_OUTPUT_MAX_BYTES);
  });
});
