/**
 * CLI MCP 运行时端口：按工作区持有连接，可在轮次之间整体重载。
 *
 * 组合根只依赖这组契约；真实实现在 `adapters/mcpTools.ts`，
 * agent 只收到 `AnyToolEntry[]`，不认识 CLI 的配置层。
 */
import type { AnyToolEntry } from "@answra/agent/composition";

/** server 来自哪一层配置；项目层覆盖全局同名项。 */
export type McpServerSource = "project" | "global";

export type McpServerStatus = "connected" | "failed" | "disabled";

/** 面板展示用端点：stdio 显示命令，http 只显示 origin，绝不展示 header 值。 */
export type McpServerEndpoint =
  | { readonly kind: "stdio"; readonly command: string; readonly args: readonly string[] }
  | { readonly kind: "http"; readonly origin: string };

export interface McpServerView {
  readonly id: string;
  readonly label?: string;
  readonly source: McpServerSource;
  readonly status: McpServerStatus;
  /** 配置里的 `enabled`；与项目级 `disabled` 列表是两回事。 */
  readonly enabled: boolean;
  /** 是否允许从 `/mcp` 启停；配置里 `enabled=false` 时只能改文件。 */
  readonly toggleable: boolean;
  readonly toolCount: number;
  readonly toolNames: readonly string[];
  readonly endpoint: McpServerEndpoint;
  readonly configPath: string;
  /** 失败原因或禁用原因；已脱敏、已截断。 */
  readonly reason?: string;
}

export interface McpSnapshot {
  readonly servers: readonly McpServerView[];
  /** 配置层问题（坏条目、读盘失败）；不是单个 server 的连接错误。 */
  readonly diagnostics: readonly string[];
}

/** 一次配置重载的结果；`changed` 为 false 时 entries 是当前已应用的条目。 */
export interface McpRefreshResult {
  readonly entries: readonly AnyToolEntry[];
  /** 磁盘配置与当前连接不一致，且已经应用。 */
  readonly changed: boolean;
  /** 本次重载发现的问题；调用方负责提示用户，不直写 stderr。 */
  readonly diagnostics: readonly string[];
  readonly snapshot: McpSnapshot;
}

/** 面板动作（重连 / 启停）后的结果；与一次重载相同，含刷新后的视图。 */
export type McpUpdateResult = McpRefreshResult;

export interface McpRuntime {
  /** 首次加载；同一工作区重复调用复用已有连接。 */
  load(workspaceRoot: string): Promise<readonly AnyToolEntry[]>;
  /** 重读两层配置文件，变化时重建条目；不变化时直接返回当前条目。 */
  refresh(workspaceRoot: string): Promise<McpRefreshResult>;
  /** 当前连接与配置的只读快照；不重读磁盘，供 `/mcp` 面板打开时使用。 */
  snapshot(workspaceRoot: string): Promise<McpSnapshot>;
  /** 强制重连单个 server；`"all"` 只重试当前失败的 server。 */
  reconnect(workspaceRoot: string, target: string): Promise<McpUpdateResult>;
  /** 写入项目级 disabled 列表并立即重载。 */
  setEnabled(workspaceRoot: string, serverId: string, enabled: boolean): Promise<McpUpdateResult>;
  dispose(): Promise<void>;
}

/** TUI 只依赖这组动作；工作区与 host 同步由组合根闭合，面板不认识运行时实现。 */
export interface McpPanelPort {
  snapshot(): Promise<McpSnapshot>;
  reconnect(target: string): Promise<McpSnapshot>;
  setEnabled(serverId: string, enabled: boolean): Promise<McpSnapshot>;
}
