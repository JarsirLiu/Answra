import { type McpCallToolResult, McpError, type McpTool } from "@answra/mcp";
import type { McpServerDefinition } from "@answra/shared/schema";
import { describe, expect, it } from "vitest";
import { type ToolContext, ToolRegistry, toolId } from "../../../src/core/tool";
import { MCP_TOOL_GROUP_ID } from "../../../src/core/tool/ids";
import {
  createMcpToolCatalog,
  createMcpToolEntry,
  mcpModelToolName,
  mcpToolId,
  modelText,
  uniqueModelToolName,
} from "../../../src/core/tool/mcp";

const SERVER: McpServerDefinition = {
  id: "files",
  label: "Files",
  transport: "stdio",
  command: "node",
};

const TOOL: McpTool = {
  name: "read.file",
  description: "读取文件",
  inputSchema: { type: "object", properties: { path: { type: "string" } } },
  annotations: { readOnlyHint: true },
};

const CONTEXT: ToolContext = {
  toolCallId: "call-1",
  signal: new AbortController().signal,
  workspaceRoot: null,
  runId: "run-1",
  sessionId: "session-1",
};

describe("MCP tool naming", () => {
  it("sanitizes provider-invalid characters and truncates to the limit", () => {
    expect(mcpModelToolName("files", "read.file")).toBe("mcp_files_read_file");
    const long = mcpModelToolName("files", "x".repeat(200));
    expect(long).toHaveLength(64);
    expect(mcpToolId("files", "read.file")).toBe("mcp:files:read.file");
  });

  it("adds a suffix on collisions without exceeding the limit", () => {
    const used = new Set(["mcp_files_read_file"]);
    expect(uniqueModelToolName("mcp_files_read_file", used)).toBe("mcp_files_read_file_2");
    const longBase = "m".repeat(64);
    const candidate = uniqueModelToolName(longBase, new Set([longBase]));
    expect(candidate).toHaveLength(64);
    expect(candidate.endsWith("_2")).toBe(true);
  });
});

describe("MCP tool entry", () => {
  it("maps annotations, timeout and model text", async () => {
    const entry = createMcpToolEntry({
      server: SERVER,
      tool: TOOL,
      client: {
        async callTool() {
          return { content: [{ type: "text", text: "file body" }], isError: false };
        },
      },
      modelName: "mcp_files_read_file",
    });

    expect(entry.metadata).toMatchObject({
      name: "mcp_files_read_file",
      readOnly: true,
      destructive: true,
      concurrentSafe: false,
      timeoutMs: 60_000,
    });
    const result = await entry.handler({ path: "a.txt" }, CONTEXT);
    expect(result).toEqual({ content: [{ type: "text", text: "file body" }], isError: false });
    expect(entry.formatModelContent?.(result as McpCallToolResult)).toBe("file body");
  });

  it("turns isError into a tool failure without throwing", async () => {
    const entry = createMcpToolEntry({
      server: SERVER,
      tool: TOOL,
      client: {
        async callTool() {
          return { content: [{ type: "text", text: "denied" }], isError: true };
        },
      },
      modelName: "mcp_files_read_file",
    });

    await expect(entry.handler({}, CONTEXT)).resolves.toEqual({
      ok: false,
      code: "handler-failed",
      message: "denied",
    });
  });

  it("maps client timeouts to the timeout failure code", async () => {
    const entry = createMcpToolEntry({
      server: SERVER,
      tool: TOOL,
      client: {
        async callTool() {
          throw new McpError("timeout", "took too long");
        },
      },
      modelName: "mcp_files_read_file",
    });

    await expect(entry.handler({}, CONTEXT)).resolves.toEqual({
      ok: false,
      code: "timeout",
      message: "took too long",
    });
  });

  it("projects non-text blocks as explicit placeholders", () => {
    expect(
      modelText({
        content: [
          { type: "text", text: "line" },
          { type: "image", data: "AAAA", mimeType: "image/png" },
          { type: "resource_link", uri: "file:///a", name: "a" },
          { type: "unknown", originalType: "video" },
        ],
        isError: false,
      }),
    ).toBe(
      "line\n[图片 image/png，约 3 字节；未注入模型]\n[资源 a] file:///a\n[不支持的 MCP 内容：video]",
    );
  });

  it("uses structuredContent when there is no text block", () => {
    expect(modelText({ content: [], structuredContent: { ok: true }, isError: false })).toBe(
      '{\n  "ok": true\n}',
    );
  });
});

describe("MCP tool catalog", () => {
  it("skips failed servers, filters allowedTools and dedupes model names", async () => {
    const closed: string[] = [];
    const statuses: string[] = [];
    const catalog = await createMcpToolCatalog({
      servers: [
        SERVER,
        { id: "other", transport: "http", url: "https://mcp.example.test/mcp" },
        { id: "broken", transport: "stdio", command: "node" },
      ],
      onStatus: (line) => statuses.push(line),
      connect: async (server) => {
        if (server.id === "broken") throw new Error("spawn failed");
        return {
          async listTools() {
            return {
              tools:
                server.id === "files"
                  ? [TOOL, { ...TOOL, name: "write.file" }]
                  : [{ ...TOOL, name: "read.file" }],
              ignored: 0,
            };
          },
          async callTool() {
            return { content: [], isError: false };
          },
          async close() {
            closed.push(server.id);
          },
        };
      },
    });

    expect(catalog.entries.map((entry) => entry.metadata.name)).toEqual([
      "mcp_files_read_file",
      "mcp_files_write_file",
      "mcp_other_read_file",
    ]);
    expect(catalog.servers).toEqual([
      { id: "files", label: "Files", toolCount: 2 },
      { id: "other", toolCount: 1 },
    ]);
    expect(statuses.some((line) => line.includes("broken"))).toBe(true);

    await catalog.dispose();
    expect(closed.sort()).toEqual(["files", "other"]);
  });

  it("drops tools without an object inputSchema and reports the count", async () => {
    const statuses: string[] = [];
    const catalog = await createMcpToolCatalog({
      servers: [SERVER],
      onStatus: (line) => statuses.push(line),
      connect: async () => ({
        async listTools() {
          return {
            tools: [{ ...TOOL, inputSchema: { type: "string" } }],
            ignored: 0,
          };
        },
        async callTool() {
          return { content: [], isError: false };
        },
        async close() {},
      }),
    });

    expect(catalog.entries).toEqual([]);
    expect(statuses.some((line) => line.includes("object inputSchema"))).toBe(true);
  });

  it("keeps one entry per tool id when a server repeats a tool name", async () => {
    const statuses: string[] = [];
    const catalog = await createMcpToolCatalog({
      servers: [SERVER],
      onStatus: (line) => statuses.push(line),
      connect: async () => ({
        async listTools() {
          return { tools: [TOOL, { ...TOOL }], ignored: 0 };
        },
        async callTool() {
          return { content: [], isError: false };
        },
        async close() {},
      }),
    });

    expect(catalog.entries.map((entry) => entry.id)).toEqual(["mcp:files:read.file"]);
    expect(catalog.servers).toEqual([{ id: "files", label: "Files", toolCount: 1 }]);
    expect(statuses.some((line) => line.includes("工具名重复"))).toBe(true);
  });
});

describe("mcp:* authorization", () => {
  it("expands registered MCP tools and allows an empty group", () => {
    const registry = new ToolRegistry();
    const entry = createMcpToolEntry({
      server: SERVER,
      tool: TOOL,
      client: {
        async callTool() {
          return { content: [], isError: false };
        },
      },
      modelName: "mcp_files_read_file",
    });
    registry.register(entry);

    expect(
      Object.keys(
        registry.authorize(
          { tools: [MCP_TOOL_GROUP_ID], optionalGroups: [MCP_TOOL_GROUP_ID] },
          CONTEXT,
        ),
      ),
    ).toEqual(["mcp_files_read_file"]);
    expect(
      Object.keys(
        new ToolRegistry().authorize(
          { tools: [MCP_TOOL_GROUP_ID], optionalGroups: [MCP_TOOL_GROUP_ID] },
          CONTEXT,
        ),
      ),
    ).toEqual([]);
  });

  it("rejects unknown empty groups", () => {
    expect(() => new ToolRegistry().authorize({ tools: [toolId("workspace:*")] }, CONTEXT)).toThrow(
      /工具组为空/,
    );
  });
});
