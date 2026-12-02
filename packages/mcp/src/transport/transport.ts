/** 传输只负责搬运 JSON-RPC 消息；请求 id、超时与结果校验都在 client 层。 */
import type { JsonRpcMessage } from "../protocol/jsonRpc";

export interface McpTransport {
  send(message: JsonRpcMessage): Promise<void>;
  onMessage(listener: (message: JsonRpcMessage) => void): () => void;
  /** 连接被动关闭时触发；主动 `close()` 不应再触发业务错误。 */
  onClose(listener: (error: Error) => void): () => void;
  close(): Promise<void>;
  /** Streamable HTTP 在 initialize 后把协商版本写进后续请求头。 */
  setProtocolVersion?(version: string): void;
  /** Streamable HTTP 在 initialize 响应后由传输层记录，供后续请求回传。 */
  readonly sessionId?: string;
}
