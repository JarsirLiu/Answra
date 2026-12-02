/** JSON-RPC 2.0 线格式：只做结构与类型归一，不承载 MCP 方法语义。 */
import { McpError } from "./errors";

export type JsonRpcId = string | number;

export interface JsonRpcRequest {
  readonly jsonrpc: "2.0";
  readonly id: JsonRpcId;
  readonly method: string;
  readonly params?: unknown;
}

export interface JsonRpcNotification {
  readonly jsonrpc: "2.0";
  readonly method: string;
  readonly params?: unknown;
}

export interface JsonRpcSuccess {
  readonly jsonrpc: "2.0";
  readonly id: JsonRpcId;
  readonly result: unknown;
}

export interface JsonRpcFailure {
  readonly jsonrpc: "2.0";
  readonly id: JsonRpcId | null;
  readonly error: { readonly code: number; readonly message: string; readonly data?: unknown };
}

export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcSuccess | JsonRpcFailure;

export function isJsonRpcRequest(message: JsonRpcMessage): message is JsonRpcRequest {
  return "method" in message && "id" in message;
}

export function isJsonRpcNotification(message: JsonRpcMessage): message is JsonRpcNotification {
  return "method" in message && !("id" in message);
}

export function isJsonRpcSuccess(message: JsonRpcMessage): message is JsonRpcSuccess {
  return "id" in message && "result" in message;
}

export function isJsonRpcFailure(message: JsonRpcMessage): message is JsonRpcFailure {
  return "id" in message && "error" in message;
}

/** 把一行/一帧 JSON 解析成已校验的 JSON-RPC 消息；不合法即 `invalid-message`。 */
export function parseJsonRpcMessage(raw: string): JsonRpcMessage {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new McpError("invalid-message", "MCP 消息不是合法 JSON", { cause: error });
  }
  if (!isRecord(parsed) || parsed.jsonrpc !== "2.0") {
    throw new McpError("invalid-message", "MCP 消息缺少 jsonrpc 2.0");
  }
  if ("method" in parsed) {
    if (typeof parsed.method !== "string" || parsed.method.length === 0) {
      throw new McpError("invalid-message", "MCP 方法名必须是非空字符串");
    }
    if (!("id" in parsed)) return parsed as unknown as JsonRpcNotification;
    if (!isJsonRpcId(parsed.id)) throw new McpError("invalid-message", "MCP 请求 id 非法");
    return parsed as unknown as JsonRpcRequest;
  }
  if (!("id" in parsed)) throw new McpError("invalid-message", "MCP 响应缺少 id");
  if (!isJsonRpcId(parsed.id) && parsed.id !== null) {
    throw new McpError("invalid-message", "MCP 响应 id 非法");
  }
  if ("result" in parsed) return parsed as unknown as JsonRpcSuccess;
  if (isRecord(parsed.error) && typeof parsed.error.code === "number") {
    if (typeof parsed.error.message !== "string") {
      throw new McpError("invalid-message", "MCP 错误响应缺少 message");
    }
    return parsed as unknown as JsonRpcFailure;
  }
  throw new McpError("invalid-message", "MCP 响应既没有 result 也没有 error");
}

export function serializeJsonRpcMessage(message: JsonRpcMessage): string {
  return JSON.stringify(message);
}

function isJsonRpcId(value: unknown): value is JsonRpcId {
  return typeof value === "string" || typeof value === "number";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
