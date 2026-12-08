import { describe, expect, it } from "vitest";
import {
  type AnyToolEntry,
  createAuthorizedToolSet,
  defineTool,
  type ToolMetadata,
  type ToolSessionContext,
  toolId,
} from "../../../src/core/tool";

const BASE_METADATA: ToolMetadata = {
  name: "Test",
  description: "test tool",
  readOnly: true,
  destructive: false,
  concurrentSafe: true,
  sideEffectScope: "none",
  timeoutMs: 1_000,
  maxOutputBytes: 1_024,
  resultBudget: { strategy: "inline", maxModelChars: 1_024 },
};

function testTool(id: string, name: string): AnyToolEntry {
  return defineTool<string, string>({
    id: toolId(id),
    metadata: { ...BASE_METADATA, name },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    handler: async () => "ok",
  });
}

const CONTEXT: ToolSessionContext = {
  signal: new AbortController().signal,
  workspaceRoot: null,
  runId: "run-1",
  sessionId: "session-1",
};

describe("createAuthorizedToolSet", () => {
  it("only projects authorized ids even when other tools are registered", () => {
    const entries = [testTool("workspace.read", "Read"), testTool("workspace.glob", "Glob")];

    const tools = createAuthorizedToolSet({
      entries,
      authorization: { tools: [toolId("workspace.read")] },
      context: CONTEXT,
    });

    expect(Object.keys(tools)).toEqual(["Read"]);
    expect(tools.Glob).toBeUndefined();
  });

  it("fails closed for an id that is not registered", () => {
    expect(() =>
      createAuthorizedToolSet({
        entries: [testTool("workspace.read", "Read")],
        authorization: { tools: [toolId("workspace.glob")] },
        context: CONTEXT,
      }),
    ).toThrow("工具未注册：workspace.glob");
  });

  it("allows an empty group only when declared optional", () => {
    expect(() =>
      createAuthorizedToolSet({
        entries: [],
        authorization: { tools: [toolId("mcp:*")] },
        context: CONTEXT,
      }),
    ).toThrow("工具组为空：mcp:*");

    expect(
      createAuthorizedToolSet({
        entries: [],
        authorization: { tools: [toolId("mcp:*")], optionalGroups: [toolId("mcp:*")] },
        context: CONTEXT,
      }),
    ).toEqual({});
  });
});
