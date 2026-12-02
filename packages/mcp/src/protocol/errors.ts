/** MCP 错误词汇：传输、协议、超时与关闭都在这里归一，调用方不需要读底层异常。 */
export type McpErrorCode =
  | "invalid-message"
  | "invalid-result"
  | "server-error"
  | "transport"
  | "timeout"
  | "closed"
  | "unsupported";

export class McpError extends Error {
  readonly code: McpErrorCode;
  /** JSON-RPC 错误码；只在 `server-error` 时出现。 */
  readonly rpcCode?: number;

  constructor(
    code: McpErrorCode,
    message: string,
    options?: { cause?: unknown; rpcCode?: number },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "McpError";
    this.code = code;
    if (options?.rpcCode !== undefined) this.rpcCode = options.rpcCode;
  }
}
