import { describe, expect, it } from "vitest";
import { summarizeProcess } from "../src/components/chat/processSummary";
import type { ToolCallPart } from "../src/components/tool-call/toolCallPart";

function tool(overrides: Partial<ToolCallPart> = {}): ToolCallPart {
  return {
    id: "tool-1",
    kind: "tool",
    toolCallId: "tool-1",
    toolName: "Read",
    state: "completed",
    input: { file_path: "a.ts" },
    ...overrides,
  };
}

describe("summarizeProcess", () => {
  it("counts tools by category in a stable order", () => {
    const summary = summarizeProcess([
      tool(),
      tool({
        id: "tool-2",
        toolCallId: "tool-2",
        toolName: "Grep",
        input: { pattern: "usage" },
      }),
      tool({
        id: "tool-3",
        toolCallId: "tool-3",
        toolName: "Edit",
        input: { file_path: "a.ts", old_string: "a", new_string: "b" },
      }),
    ]);

    expect(summary.steps).toBe(3);
    expect(summary.counts.map(({ label, count }) => [label, count])).toEqual([
      ["读取", 1],
      ["搜索", 1],
      ["修改", 1],
    ]);
    expect(summary.failedSteps).toBe(0);
    expect(summary.interruptedSteps).toBe(0);
  });

  it("separates failed, denied, and interrupted steps", () => {
    const summary = summarizeProcess([
      tool({ state: "failed" }),
      tool({ id: "tool-2", toolCallId: "tool-2", state: "denied" }),
      tool({ id: "tool-3", toolCallId: "tool-3", state: "interrupted" }),
    ]);

    expect(summary.failedSteps).toBe(2);
    expect(summary.interruptedSteps).toBe(1);
  });
});
