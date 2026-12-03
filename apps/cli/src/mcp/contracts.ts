/**
 * CLI MCP 运行时端口：按工作区持有连接，可在轮次之间整体重载。
 *
 * 组合根只依赖这组契约；真实实现在 `adapters/mcpTools.ts`，
 * agent 只收到 `AnyToolEntry[]`，不认识 CLI 的配置层。
 */
import type { AnyToolEntry } from "@answra/agent/composition";

/** 一次配置重载的结果；`changed` 为 false 时 entries 是当前已应用的条目。 */
export interface McpRefreshResult {
  readonly entries: readonly AnyToolEntry[];
  /** 磁盘配置与当前连接不一致，且已经应用。 */
  readonly changed: boolean;
  /** 本次重载发现的问题；调用方负责提示用户，不直写 stderr。 */
  readonly diagnostics: readonly string[];
}

export interface McpRuntime {
  /** 首次加载；同一工作区重复调用复用已有连接。 */
  load(workspaceRoot: string): Promise<readonly AnyToolEntry[]>;
  /** 重读两层配置文件，变化时重建条目；不变化时直接返回当前条目。 */
  refresh(workspaceRoot: string): Promise<McpRefreshResult>;
  dispose(): Promise<void>;
}
