import type { ToolSet } from "ai";
import { describe, expect, it } from "vitest";
import { createToolCallRepair } from "../../../src/core/tool/aliases";

const TOOLS = {
  Read: {},
  Glob: {},
  Grep: {},
  RunCommand: {},
  Edit: {},
} as unknown as ToolSet;

function options(toolName: string) {
  return {
    system: undefined,
    messages: [],
    toolCall: {
      type: "tool-call" as const,
      toolCallId: "call-1",
      toolName,
      input: "{}",
    },
    tools: TOOLS,
    inputSchema: async () => ({}),
    error: {} as never,
  };
}

describe("createToolCallRepair", () => {
  it("maps Claude Code aliases onto authorized wire names", async () => {
    const repair = createToolCallRepair(TOOLS);

    await expect(repair(options("Bash"))).resolves.toMatchObject({ toolName: "RunCommand" });
    await expect(repair(options("Update"))).resolves.toMatchObject({ toolName: "Edit" });
    await expect(repair(options("workspace.glob"))).resolves.toMatchObject({ toolName: "Glob" });
  });

  it("keeps an exact tool name regardless of case", async () => {
    const repair = createToolCallRepair(TOOLS);

    await expect(repair(options("glob"))).resolves.toMatchObject({ toolName: "Glob" });
  });

  it("returns null when the alias target is not authorized or tools are missing", async () => {
    const repair = createToolCallRepair(TOOLS);

    await expect(repair(options("WebSearch"))).resolves.toBeNull();
    await expect(createToolCallRepair(undefined)(options("Bash"))).resolves.toBeNull();
  });

  it("does not fabricate a tool that is absent from this request", async () => {
    const restricted = { Read: {} } as unknown as ToolSet;
    const repair = createToolCallRepair(restricted);

    await expect(repair(options("workspace.glob"))).resolves.toBeNull();
    await expect(repair(options("Bash"))).resolves.toBeNull();
  });
});
