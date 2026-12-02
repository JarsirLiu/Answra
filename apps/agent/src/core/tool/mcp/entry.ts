/**
 * 把单个 MCP tool 映射成 Agent 工具契约：输入交给 server，结果只投影为模型文本。
 * 不在这里建立连接或发现工具；连接生命周期属于 `catalog.ts`。
 */
import type { McpCallToolResult, McpTool } from "@answra/mcp";
import { McpError } from "@answra/mcp";
import type { McpServerDefinition } from "@answra/shared/schema";
import type { JSONSchema7 } from "ai";
import { defineTool, type ToolEntry, type ToolHandlerFailure } from "../contracts";
import { mcpToolId } from "./toolName";

export const MCP_TOOL_TIMEOUT_MS = 60_000;
export const MCP_TOOL_MAX_OUTPUT_BYTES = 64 * 1024;
export const MCP_TOOL_MODEL_MAX_CHARS = 32_000;

/** 条目只依赖调用端口；连接与发现属于 catalog，便于测试与复用。 */
export interface McpToolClient {
  callTool(name: string, args: Readonly<Record<string, unknown>>): Promise<McpCallToolResult>;
}

export interface McpToolEntryOptions {
  readonly server: McpServerDefinition;
  readonly tool: McpTool;
  readonly client: McpToolClient;
  /** catalog 已去重的模型工具名。 */
  readonly modelName: string;
}

export function createMcpToolEntry({
  server,
  tool,
  client,
  modelName,
}: McpToolEntryOptions): ToolEntry<Record<string, unknown>, McpCallToolResult> {
  const annotations = tool.annotations;
  const label = server.label ?? server.id;
  return defineTool<Record<string, unknown>, McpCallToolResult>({
    id: mcpToolId(server.id, tool.name),
    metadata: {
      name: modelName,
      description: `[MCP:${label}] ${tool.description ?? tool.title ?? tool.name}`,
      readOnly: annotations?.readOnlyHint ?? false,
      // 未声明时按破坏性处理：第三方 server 的能力边界不能靠乐观推断。
      destructive: annotations?.destructiveHint ?? true,
      concurrentSafe: false,
      sideEffectScope: server.transport === "stdio" ? "process" : "network",
      timeoutMs: MCP_TOOL_TIMEOUT_MS,
      maxOutputBytes: MCP_TOOL_MAX_OUTPUT_BYTES,
      resultBudget: {
        strategy: "truncate",
        maxModelChars: MCP_TOOL_MODEL_MAX_CHARS,
        maxModelBytes: MCP_TOOL_MAX_OUTPUT_BYTES,
      },
    },
    inputSchema: tool.inputSchema as unknown as JSONSchema7,
    validateInput(input) {
      return isRecord(input)
        ? undefined
        : { ok: false, code: "invalid-input", message: "MCP 工具参数必须是对象" };
    },
    async handler(input): Promise<McpCallToolResult | ToolHandlerFailure> {
      try {
        const result = await client.callTool(tool.name, input);
        if (result.isError) {
          return {
            ok: false,
            code: "handler-failed",
            message: modelText(result) || `MCP 工具 ${tool.name} 返回错误`,
          };
        }
        return result;
      } catch (error) {
        return {
          ok: false,
          code:
            error instanceof McpError && error.code === "timeout" ? "timeout" : "handler-failed",
          message: errorMessage(error),
        };
      }
    },
    formatModelContent: modelText,
  });
}

export function modelText(result: McpCallToolResult): string {
  const parts: string[] = [];
  for (const block of result.content) {
    switch (block.type) {
      case "text":
        parts.push(block.text);
        break;
      case "image":
        parts.push(`[图片 ${block.mimeType}，约 ${base64Bytes(block.data)} 字节；未注入模型]`);
        break;
      case "audio":
        parts.push(`[音频 ${block.mimeType}，约 ${base64Bytes(block.data)} 字节；未注入模型]`);
        break;
      case "resource_link":
        parts.push(`[资源 ${block.name}] ${block.uri}`);
        break;
      case "resource":
        parts.push(
          block.resource.text ??
            `[资源 ${block.resource.uri}${block.resource.mimeType === undefined ? "" : ` (${block.resource.mimeType})`}]`,
        );
        break;
      case "unknown":
        parts.push(`[不支持的 MCP 内容：${block.originalType}]`);
        break;
    }
  }
  if (parts.length === 0 && result.structuredContent !== undefined) {
    return JSON.stringify(result.structuredContent, null, 2);
  }
  return parts.join("\n");
}

function base64Bytes(data: string): number {
  return Math.floor((data.length * 3) / 4);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
