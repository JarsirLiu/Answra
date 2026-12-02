/**
 * Streamable HTTP 传输（MCP 2025-06-18）：单 URL POST JSON-RPC，
 * 响应可以是 `application/json` 或 `text/event-stream`；session 与协议版本通过头回传。
 *
 * v1 不建立 GET 长连接，因此收不到 server 主动推送；工具调用与列表不依赖它。
 */
import { McpError } from "../protocol/errors";
import {
  type JsonRpcMessage,
  parseJsonRpcMessage,
  serializeJsonRpcMessage,
} from "../protocol/jsonRpc";
import type { McpTransport } from "./transport";

export const MCP_HTTP_REQUEST_TIMEOUT_MS = 30_000;
const MCP_HTTP_ERROR_BODY_MAX_CHARS = 2_000;

export interface McpStreamableHttpTransportOptions {
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetchImpl?: typeof fetch;
  readonly requestTimeoutMs?: number;
}

export class McpStreamableHttpTransport implements McpTransport {
  private readonly url: string;
  private readonly headers: Readonly<Record<string, string>>;
  private readonly fetchImpl: typeof fetch;
  private readonly requestTimeoutMs: number;
  private readonly messageListeners = new Set<(message: JsonRpcMessage) => void>();
  private readonly closeListeners = new Set<(error: Error) => void>();
  private currentSessionId: string | undefined;
  private protocolVersion: string | undefined;
  private closed = false;

  constructor(options: McpStreamableHttpTransportOptions) {
    this.url = options.url;
    this.headers = options.headers ?? {};
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.requestTimeoutMs = options.requestTimeoutMs ?? MCP_HTTP_REQUEST_TIMEOUT_MS;
  }

  get sessionId(): string | undefined {
    return this.currentSessionId;
  }

  setProtocolVersion(version: string): void {
    this.protocolVersion = version;
  }

  async send(message: JsonRpcMessage): Promise<void> {
    if (this.closed) throw new McpError("closed", "MCP HTTP 传输已关闭");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    try {
      const response = await this.fetchImpl(this.url, {
        method: "POST",
        headers: this.buildHeaders(),
        body: serializeJsonRpcMessage(message),
        signal: controller.signal,
      });
      const sessionId = response.headers.get("mcp-session-id");
      if (sessionId !== null && sessionId.length > 0) this.currentSessionId = sessionId;

      if (response.status === 202 || response.status === 204) return;
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).slice(
          0,
          MCP_HTTP_ERROR_BODY_MAX_CHARS,
        );
        throw new McpError(
          "transport",
          `MCP HTTP 请求失败：${response.status}${detail.length > 0 ? ` ${detail}` : ""}`,
        );
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (contentType.includes("text/event-stream")) {
        await this.consumeEventStream(response);
        return;
      }
      const raw = await response.text();
      if (raw.trim().length === 0) return;
      this.dispatch(parseJsonRpcMessage(raw));
    } catch (error) {
      if (error instanceof McpError) throw error;
      if (isAbortError(error)) {
        throw new McpError("timeout", `MCP HTTP 请求超时（${this.requestTimeoutMs}ms）`, {
          cause: error,
        });
      }
      throw new McpError("transport", "MCP HTTP 请求失败", { cause: error });
    } finally {
      clearTimeout(timer);
    }
  }

  onMessage(listener: (message: JsonRpcMessage) => void): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  onClose(listener: (error: Error) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.currentSessionId === undefined) return;
    try {
      await this.fetchImpl(this.url, {
        method: "DELETE",
        headers: this.buildHeaders(),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch {
      // 关闭阶段的 DELETE 失败不改变已经结束的会话；不把它升级为业务错误。
    }
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...this.headers,
    };
    if (this.currentSessionId !== undefined) headers["mcp-session-id"] = this.currentSessionId;
    if (this.protocolVersion !== undefined) headers["mcp-protocol-version"] = this.protocolVersion;
    return headers;
  }

  private async consumeEventStream(response: Response): Promise<void> {
    if (response.body === null) throw new McpError("transport", "MCP SSE 响应没有 body");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const { events, rest } = splitSseEvents(buffer);
        buffer = rest;
        for (const event of events) this.dispatchEvent(event);
      }
      buffer += decoder.decode();
      for (const event of splitSseEvents(`${buffer}\n\n`).events) this.dispatchEvent(event);
    } finally {
      reader.releaseLock();
    }
  }

  private dispatchEvent(data: string): void {
    if (data.trim().length === 0) return;
    this.dispatch(parseJsonRpcMessage(data));
  }

  private dispatch(message: JsonRpcMessage): void {
    for (const listener of this.messageListeners) listener(message);
  }
}

function splitSseEvents(raw: string): { events: string[]; rest: string } {
  const normalized = raw.replaceAll("\r\n", "\n");
  const parts = normalized.split("\n\n");
  const rest = parts.pop() ?? "";
  const events: string[] = [];
  for (const block of parts) {
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length > 0) events.push(dataLines.join("\n"));
  }
  return { events, rest };
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { readonly name?: unknown }).name === "AbortError"
  );
}
