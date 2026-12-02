/** stdio 传输：换行分隔 UTF-8 JSON-RPC；stderr 只当日志，不进入协议通道。 */
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { McpError } from "../protocol/errors";
import {
  type JsonRpcMessage,
  parseJsonRpcMessage,
  serializeJsonRpcMessage,
} from "../protocol/jsonRpc";
import type { McpTransport } from "./transport";

/** 单条消息上限；超过即视为协议失序，不把内存交给不可信 server。 */
export const MCP_STDIO_MAX_MESSAGE_BYTES = 8 * 1024 * 1024;
const STDERR_MAX_LINE_CHARS = 4_096;
const CLOSE_GRACE_MS = 2_000;

export interface McpStdioTransportOptions {
  readonly command: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
  readonly onStderr?: (line: string) => void;
  readonly maxMessageBytes?: number;
}

export class McpStdioTransport implements McpTransport {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly maxMessageBytes: number;
  private readonly onStderr: ((line: string) => void) | undefined;
  private readonly messageListeners = new Set<(message: JsonRpcMessage) => void>();
  private readonly closeListeners = new Set<(error: Error) => void>();
  private stdoutBuffer = "";
  private stderrBuffer = "";
  private closed = false;
  private closing = false;

  constructor(options: McpStdioTransportOptions) {
    this.maxMessageBytes = options.maxMessageBytes ?? MCP_STDIO_MAX_MESSAGE_BYTES;
    this.onStderr = options.onStderr;
    this.child = spawn(options.command, [...(options.args ?? [])], {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      env: { ...process.env, ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.consumeStdout(chunk));
    this.child.stderr.on("data", (chunk: string) => this.consumeStderr(chunk));
    this.child.on("error", (error) =>
      this.fail(new McpError("transport", "MCP 进程启动失败", { cause: error })),
    );
    this.child.on("exit", (code, signal) => {
      if (this.closing) return;
      this.fail(
        new McpError(
          "transport",
          `MCP server 已退出（code=${code ?? "null"}, signal=${signal ?? "null"}）`,
        ),
      );
    });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  async send(message: JsonRpcMessage): Promise<void> {
    if (this.closed) throw new McpError("closed", "MCP stdio 传输已关闭");
    const line = `${serializeJsonRpcMessage(message)}\n`;
    await new Promise<void>((resolve, reject) => {
      this.child.stdin.write(line, "utf8", (error) => {
        if (error) reject(new McpError("transport", "写入 MCP 进程失败", { cause: error }));
        else resolve();
      });
    });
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
    this.closing = true;
    this.closed = true;
    this.child.stdin.end();
    const exited = new Promise<void>((resolve) => {
      if (this.child.exitCode !== null) {
        resolve();
        return;
      }
      this.child.once("exit", () => resolve());
    });
    const timer = setTimeout(() => this.child.kill(), CLOSE_GRACE_MS);
    timer.unref?.();
    try {
      await exited;
    } finally {
      clearTimeout(timer);
    }
  }

  private consumeStdout(chunk: string): void {
    this.stdoutBuffer += chunk;
    for (;;) {
      const newline = this.stdoutBuffer.indexOf("\n");
      if (newline < 0) break;
      const line = this.stdoutBuffer.slice(0, newline).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (line.length === 0) continue;
      if (Buffer.byteLength(line, "utf8") > this.maxMessageBytes) {
        this.fail(new McpError("invalid-message", "MCP 消息超过大小上限"));
        return;
      }
      let message: JsonRpcMessage;
      try {
        message = parseJsonRpcMessage(line);
      } catch (error) {
        this.fail(
          error instanceof Error ? error : new McpError("invalid-message", "MCP 消息解析失败"),
        );
        return;
      }
      for (const listener of this.messageListeners) listener(message);
    }
    if (Buffer.byteLength(this.stdoutBuffer, "utf8") > this.maxMessageBytes) {
      this.fail(new McpError("invalid-message", "MCP 消息超过大小上限"));
    }
  }

  private consumeStderr(chunk: string): void {
    if (this.onStderr === undefined) return;
    this.stderrBuffer += chunk;
    for (;;) {
      const newline = this.stderrBuffer.indexOf("\n");
      if (newline < 0) break;
      const line = this.stderrBuffer.slice(0, newline).replace(/\r$/, "");
      this.stderrBuffer = this.stderrBuffer.slice(newline + 1);
      if (line.length > 0) this.onStderr(line.slice(0, STDERR_MAX_LINE_CHARS));
    }
    if (this.stderrBuffer.length > STDERR_MAX_LINE_CHARS) {
      this.onStderr(this.stderrBuffer.slice(0, STDERR_MAX_LINE_CHARS));
      this.stderrBuffer = "";
    }
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.child.kill();
    for (const listener of this.closeListeners) listener(error);
  }
}
