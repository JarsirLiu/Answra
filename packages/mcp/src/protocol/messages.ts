/** MCP 方法结果的结构校验：server 是不可信输入，边界只在这里收窄一次。 */
import { McpError } from "./errors";

/** v1 使用的 MCP 规范版本；工具子集在 2024-11-05 之后保持稳定。 */
export const MCP_PROTOCOL_VERSION = "2025-06-18";
export const MCP_CLIENT_NAME = "answra";
export const MCP_CLIENT_VERSION = "0.1.0";
export const MCP_TOOLS_MAX_PAGES = 20;
export const MCP_TOOLS_MAX_COUNT = 512;

export interface McpServerInfo {
  readonly name: string;
  readonly version: string;
  readonly title?: string;
}

export interface McpInitializeResult {
  readonly protocolVersion: string;
  readonly capabilities: Readonly<Record<string, unknown>>;
  readonly serverInfo: McpServerInfo;
  readonly instructions?: string;
}

export interface McpToolAnnotations {
  readonly title?: string;
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

export interface McpTool {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly outputSchema?: Readonly<Record<string, unknown>>;
  readonly annotations?: McpToolAnnotations;
}

export type McpContentBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly data: string; readonly mimeType: string }
  | { readonly type: "audio"; readonly data: string; readonly mimeType: string }
  | {
      readonly type: "resource_link";
      readonly uri: string;
      readonly name: string;
      readonly description?: string;
    }
  | {
      readonly type: "resource";
      readonly resource: {
        readonly uri: string;
        readonly text?: string;
        readonly blob?: string;
        readonly mimeType?: string;
      };
    }
  | { readonly type: "unknown"; readonly originalType: string };

export interface McpCallToolResult {
  readonly content: readonly McpContentBlock[];
  readonly structuredContent?: unknown;
  readonly isError: boolean;
}

export interface McpToolList {
  readonly tools: readonly McpTool[];
  readonly nextCursor?: string;
  /** 结构不合法而被跳过的 tool 数；不静默吞掉。 */
  readonly ignored: number;
}

export function parseInitializeResult(value: unknown): McpInitializeResult {
  const record = requireRecord(value, "initialize result");
  const protocolVersion = requireString(record.protocolVersion, "protocolVersion");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(protocolVersion)) {
    throw new McpError("invalid-result", `MCP 协议版本格式非法：${protocolVersion}`);
  }
  const capabilities = requireRecord(record.capabilities, "capabilities");
  const serverInfo = requireRecord(record.serverInfo, "serverInfo");
  const instructions = record.instructions;
  return {
    protocolVersion,
    capabilities,
    serverInfo: {
      name: requireString(serverInfo.name, "serverInfo.name"),
      version: requireString(serverInfo.version, "serverInfo.version"),
      ...(typeof serverInfo.title === "string" ? { title: serverInfo.title } : {}),
    },
    ...(typeof instructions === "string" ? { instructions } : {}),
  };
}

export function parseToolList(value: unknown): McpToolList {
  const record = requireRecord(value, "tools/list result");
  if (!Array.isArray(record.tools)) throw new McpError("invalid-result", "tools 必须是数组");
  const tools: McpTool[] = [];
  let ignored = 0;
  for (const candidate of record.tools) {
    const tool = parseTool(candidate);
    if (tool === null) {
      ignored += 1;
      continue;
    }
    tools.push(tool);
  }
  const nextCursor = record.nextCursor;
  if (nextCursor !== undefined && typeof nextCursor !== "string") {
    throw new McpError("invalid-result", "nextCursor 必须是字符串");
  }
  return { tools, ...(nextCursor === undefined ? {} : { nextCursor }), ignored };
}

export function parseCallToolResult(value: unknown): McpCallToolResult {
  const record = requireRecord(value, "tools/call result");
  if (!Array.isArray(record.content)) {
    throw new McpError("invalid-result", "tools/call content 必须是数组");
  }
  const content = record.content.map(parseContentBlock);
  if (record.isError !== undefined && typeof record.isError !== "boolean") {
    throw new McpError("invalid-result", "tools/call isError 必须是布尔值");
  }
  return {
    content,
    ...(record.structuredContent === undefined
      ? {}
      : { structuredContent: record.structuredContent }),
    isError: record.isError === true,
  };
}

function parseTool(value: unknown): McpTool | null {
  if (!isRecord(value)) return null;
  if (typeof value.name !== "string" || value.name.length === 0) return null;
  if (!isRecord(value.inputSchema)) return null;
  const annotations = parseAnnotations(value.annotations);
  return {
    name: value.name,
    ...(typeof value.title === "string" ? { title: value.title } : {}),
    ...(typeof value.description === "string" ? { description: value.description } : {}),
    inputSchema: value.inputSchema,
    ...(isRecord(value.outputSchema) ? { outputSchema: value.outputSchema } : {}),
    ...(annotations === undefined ? {} : { annotations }),
  };
}

function parseAnnotations(value: unknown): McpToolAnnotations | undefined {
  if (!isRecord(value)) return undefined;
  return {
    ...(typeof value.title === "string" ? { title: value.title } : {}),
    ...readBoolean(value, "readOnlyHint"),
    ...readBoolean(value, "destructiveHint"),
    ...readBoolean(value, "idempotentHint"),
    ...readBoolean(value, "openWorldHint"),
  };
}

function readBoolean(
  record: Record<string, unknown>,
  key: string,
): { readonly [key: string]: boolean } {
  const value = record[key];
  return typeof value === "boolean" ? { [key]: value } : {};
}

function parseContentBlock(value: unknown): McpContentBlock {
  if (!isRecord(value) || typeof value.type !== "string") {
    return { type: "unknown", originalType: "missing" };
  }
  switch (value.type) {
    case "text":
      return typeof value.text === "string"
        ? { type: "text", text: value.text }
        : { type: "unknown", originalType: "text" };
    case "image":
      return typeof value.data === "string" && typeof value.mimeType === "string"
        ? { type: "image", data: value.data, mimeType: value.mimeType }
        : { type: "unknown", originalType: "image" };
    case "audio":
      return typeof value.data === "string" && typeof value.mimeType === "string"
        ? { type: "audio", data: value.data, mimeType: value.mimeType }
        : { type: "unknown", originalType: "audio" };
    case "resource_link":
      return typeof value.uri === "string" && typeof value.name === "string"
        ? {
            type: "resource_link",
            uri: value.uri,
            name: value.name,
            ...(typeof value.description === "string" ? { description: value.description } : {}),
          }
        : { type: "unknown", originalType: "resource_link" };
    case "resource": {
      if (!isRecord(value.resource)) {
        return { type: "unknown", originalType: "resource" };
      }
      const resource = value.resource;
      const uri = resource.uri;
      if (typeof uri !== "string") {
        return { type: "unknown", originalType: "resource" };
      }
      return {
        type: "resource",
        resource: {
          uri,
          ...(typeof resource.text === "string" ? { text: resource.text } : {}),
          ...(typeof resource.blob === "string" ? { blob: resource.blob } : {}),
          ...(typeof resource.mimeType === "string" ? { mimeType: resource.mimeType } : {}),
        },
      };
    }
    default:
      return { type: "unknown", originalType: value.type };
  }
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new McpError("invalid-result", `${label} 必须是对象`);
  return value;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new McpError("invalid-result", `${label} 必须是非空字符串`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
