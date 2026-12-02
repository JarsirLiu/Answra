/**
 * MCP client 生命周期：initialize 握手、tools/list 分页、tools/call 与关闭。
 *
 * 只实现工具子集；server 发起的请求统一回 `-32601`，不假装支持 sampling/roots。
 */
import { McpError } from "../protocol/errors";
import {
  isJsonRpcFailure,
  isJsonRpcNotification,
  isJsonRpcRequest,
  isJsonRpcSuccess,
  type JsonRpcMessage,
} from "../protocol/jsonRpc";
import {
  MCP_CLIENT_NAME,
  MCP_CLIENT_VERSION,
  MCP_PROTOCOL_VERSION,
  MCP_TOOLS_MAX_COUNT,
  MCP_TOOLS_MAX_PAGES,
  type McpCallToolResult,
  type McpInitializeResult,
  type McpToolList,
  parseCallToolResult,
  parseInitializeResult,
  parseToolList,
} from "../protocol/messages";
import type { McpTransport } from "../transport/transport";

export const MCP_DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const MCP_INITIALIZE_TIMEOUT_MS = 15_000;

export interface McpClientOptions {
  readonly transport: McpTransport;
  readonly requestTimeoutMs?: number;
  readonly clientInfo?: { readonly name: string; readonly version: string };
  /** 协议版本不一致时只提示，不中断；工具子集在这些版本间兼容。 */
  readonly onProtocolVersion?: (version: string) => void;
  readonly onNotification?: (method: string, params: unknown) => void;
  readonly onServerRequest?: (method: string) => void;
}

interface PendingRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export class McpClient {
  private readonly transport: McpTransport;
  private readonly requestTimeoutMs: number;
  private readonly clientInfo: { name: string; version: string };
  private readonly options: McpClientOptions;
  private readonly pending = new Map<string, PendingRequest>();
  private nextId = 1;
  private closedError: McpError | undefined;
  private initializeResult: McpInitializeResult | undefined;

  private constructor(options: McpClientOptions) {
    this.options = options;
    this.transport = options.transport;
    this.requestTimeoutMs = options.requestTimeoutMs ?? MCP_DEFAULT_REQUEST_TIMEOUT_MS;
    this.clientInfo = options.clientInfo ?? { name: MCP_CLIENT_NAME, version: MCP_CLIENT_VERSION };
    this.transport.onMessage((message) => this.onMessage(message));
    this.transport.onClose((error) => this.failClosed(error));
  }

  static async connect(options: McpClientOptions): Promise<McpClient> {
    const client = new McpClient(options);
    await client.initialize();
    return client;
  }

  get serverInfo(): McpInitializeResult["serverInfo"] {
    if (this.initializeResult === undefined) {
      throw new McpError("closed", "MCP client 尚未完成 initialize");
    }
    return this.initializeResult.serverInfo;
  }

  get protocolVersion(): string {
    return this.initializeResult?.protocolVersion ?? MCP_PROTOCOL_VERSION;
  }

  async listTools(): Promise<McpToolList> {
    const tools: McpToolList["tools"][number][] = [];
    let ignored = 0;
    let cursor: string | undefined;
    for (let page = 0; page < MCP_TOOLS_MAX_PAGES; page += 1) {
      const result = parseToolList(
        await this.request("tools/list", cursor === undefined ? {} : { cursor }),
      );
      tools.push(...result.tools);
      ignored += result.ignored;
      if (tools.length > MCP_TOOLS_MAX_COUNT) {
        throw new McpError("invalid-result", `tools/list 超过 ${MCP_TOOLS_MAX_COUNT} 个工具`);
      }
      if (result.nextCursor === undefined) return { tools, ignored };
      cursor = result.nextCursor;
    }
    throw new McpError("invalid-result", `tools/list 分页超过 ${MCP_TOOLS_MAX_PAGES} 页`);
  }

  async callTool(
    name: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<McpCallToolResult> {
    if (name.length === 0) throw new McpError("invalid-result", "工具名不能为空");
    return parseCallToolResult(
      await this.request("tools/call", { name, arguments: args }, this.requestTimeoutMs),
    );
  }

  async close(): Promise<void> {
    if (this.closedError !== undefined) return;
    this.failClosed(new McpError("closed", "MCP client 已关闭"));
    await this.transport.close();
  }

  private async initialize(): Promise<void> {
    const raw = await this.request(
      "initialize",
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: this.clientInfo,
      },
      MCP_INITIALIZE_TIMEOUT_MS,
    );
    const result = parseInitializeResult(raw);
    this.initializeResult = result;
    this.transport.setProtocolVersion?.(result.protocolVersion);
    if (result.protocolVersion !== MCP_PROTOCOL_VERSION) {
      this.options.onProtocolVersion?.(result.protocolVersion);
    }
    await this.notify("notifications/initialized");
  }

  private notify(method: string, params?: unknown): Promise<void> {
    return this.transport.send({
      jsonrpc: "2.0",
      method,
      ...(params === undefined ? {} : { params }),
    });
  }

  private request(
    method: string,
    params: unknown,
    timeoutMs = this.requestTimeoutMs,
  ): Promise<unknown> {
    if (this.closedError !== undefined) return Promise.reject(this.closedError);
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(String(id));
        reject(new McpError("timeout", `MCP 请求超时：${method}（${timeoutMs}ms）`));
      }, timeoutMs);
      this.pending.set(String(id), { resolve, reject, timer });
      void this.transport.send({ jsonrpc: "2.0", id, method, params }).catch((error: unknown) => {
        this.settleFailure(
          String(id),
          error instanceof Error ? error : new McpError("transport", "MCP 请求发送失败"),
        );
      });
    });
  }

  private onMessage(message: JsonRpcMessage): void {
    if (isJsonRpcSuccess(message) || isJsonRpcFailure(message)) {
      const key = String(message.id);
      if (isJsonRpcSuccess(message)) this.settleSuccess(key, message.result);
      else {
        this.settleFailure(
          key,
          new McpError("server-error", message.error.message, { rpcCode: message.error.code }),
        );
      }
      return;
    }
    if (isJsonRpcRequest(message)) {
      this.options.onServerRequest?.(message.method);
      void this.transport
        .send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: `Answra 未实现 MCP 方法：${message.method}` },
        })
        .catch(() => undefined);
      return;
    }
    if (isJsonRpcNotification(message)) {
      this.options.onNotification?.(message.method, message.params);
    }
  }

  private settleSuccess(key: string, result: unknown): void {
    const pending = this.takePending(key);
    pending?.resolve(result);
  }

  private settleFailure(key: string, error: Error): void {
    const pending = this.takePending(key);
    pending?.reject(error);
  }

  private takePending(key: string): PendingRequest | undefined {
    const pending = this.pending.get(key);
    if (pending === undefined) return undefined;
    this.pending.delete(key);
    clearTimeout(pending.timer);
    return pending;
  }

  private failClosed(error: Error): void {
    if (this.closedError !== undefined) return;
    this.closedError =
      error instanceof McpError ? error : new McpError("closed", error.message, { cause: error });
    for (const [key, pending] of this.pending) {
      this.pending.delete(key);
      clearTimeout(pending.timer);
      pending.reject(this.closedError);
    }
  }
}
