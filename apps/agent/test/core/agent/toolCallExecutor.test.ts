import type { AgentStreamEvent } from "@answra/shared/schema";
import type { ToolSet } from "ai";
import { describe, expect, it, vi } from "vitest";
import { executeModelToolCalls } from "../../../src/core/agent/toolCallExecutor";
import type { StepEventSink } from "../../../src/core/session/contracts";

function sink(): { events: StepEventSink; recorded: AgentStreamEvent[] } {
  const recorded: AgentStreamEvent[] = [];
  return {
    recorded,
    events: {
      append: async (event) => {
        recorded.push(event);
      },
      flush: async () => undefined,
    },
  };
}

describe("executeModelToolCalls", () => {
  it("writes a failure result for an unauthorized call and keeps executing later calls", async () => {
    const execute = vi.fn(async () => ({ success: true, output: "ok", modelContent: "ok" }));
    const tools = { lookup: { execute } } as unknown as ToolSet;
    const { events, recorded } = sink();

    await expect(
      executeModelToolCalls({
        tools,
        calls: [
          { toolCallId: "call-unknown", toolName: "NotARealTool", input: {} },
          { toolCallId: "call-lookup", toolName: "lookup", input: { query: "x" } },
        ],
        messages: [],
        signal: new AbortController().signal,
        events,
        flushOutput: async () => undefined,
      }),
    ).resolves.toBe("completed");

    expect(execute).toHaveBeenCalledOnce();
    expect(recorded).toContainEqual(
      expect.objectContaining({
        type: "tool-execution-finished",
        toolCallId: "call-unknown",
        toolName: "NotARealTool",
        result: {
          success: false,
          errorText: "No such tool available: NotARealTool",
          modelContent: "No such tool available: NotARealTool",
        },
      }),
    );
    expect(recorded).toContainEqual(
      expect.objectContaining({
        type: "tool-execution-finished",
        toolCallId: "call-lookup",
        result: { success: true, output: "ok", modelContent: "ok" },
      }),
    );
    expect(recorded.filter((event) => event.type === "tool-execution-started")).toHaveLength(1);
  });

  it("finishes a turn with only unauthorized calls without throwing", async () => {
    const { events, recorded } = sink();

    await expect(
      executeModelToolCalls({
        tools: undefined,
        calls: [{ toolCallId: "call-1", toolName: "NotARealTool", input: {} }],
        messages: [],
        signal: new AbortController().signal,
        events,
        flushOutput: async () => undefined,
      }),
    ).resolves.toBe("completed");

    expect(recorded).toEqual([
      expect.objectContaining({
        type: "tool-execution-finished",
        toolCallId: "call-1",
        result: {
          success: false,
          errorText: "No such tool available: NotARealTool",
          modelContent: "No such tool available: NotARealTool",
        },
      }),
    ]);
  });

  it("stops before executing anything when the signal is already aborted", async () => {
    const execute = vi.fn();
    const { events, recorded } = sink();
    const controller = new AbortController();
    controller.abort();

    await expect(
      executeModelToolCalls({
        tools: { lookup: { execute } } as unknown as ToolSet,
        calls: [{ toolCallId: "call-1", toolName: "lookup", input: {} }],
        messages: [],
        signal: controller.signal,
        events,
        flushOutput: async () => undefined,
      }),
    ).resolves.toBe("aborted");

    expect(execute).not.toHaveBeenCalled();
    expect(recorded).toEqual([]);
  });
});
