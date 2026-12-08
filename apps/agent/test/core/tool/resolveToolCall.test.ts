import type { ToolSet } from "ai";
import { describe, expect, it, vi } from "vitest";
import { resolveToolCall } from "../../../src/core/tool/executor/resolveToolCall";

describe("resolveToolCall", () => {
  it("returns the executable definition when the tool is authorized", () => {
    const execute = vi.fn();
    const tools = { lookup: { execute } } as unknown as ToolSet;

    expect(resolveToolCall(tools, { toolCallId: "call-1", toolName: "lookup", input: {} })).toEqual(
      {
        status: "executable",
        execute,
      },
    );
  });

  it("reports a missing tools projection as unavailable", () => {
    expect(
      resolveToolCall(undefined, {
        toolCallId: "call-1",
        toolName: "NotARealTool",
        input: {},
      }),
    ).toEqual({
      status: "unavailable",
      failure: { code: "unknown-tool", message: "No such tool available: NotARealTool" },
    });
  });

  it("reports a name outside the authorized set as unavailable", () => {
    const tools = { lookup: { execute: vi.fn() } } as unknown as ToolSet;

    expect(
      resolveToolCall(tools, { toolCallId: "call-1", toolName: "NotARealTool", input: {} }),
    ).toMatchObject({
      status: "unavailable",
      failure: { code: "unknown-tool", message: "No such tool available: NotARealTool" },
    });
  });

  it("reports a definition without a local executor as unavailable", () => {
    const tools = { lookup: {} } as unknown as ToolSet;

    expect(
      resolveToolCall(tools, { toolCallId: "call-1", toolName: "lookup", input: {} }),
    ).toMatchObject({
      status: "unavailable",
      failure: { code: "unknown-tool", message: "No such tool available: lookup" },
    });
  });
});
