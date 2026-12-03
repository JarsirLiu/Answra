/**
 * MCP 工具目录：按 server 建立连接、发现 tools、生成 Agent 工具条目并统一释放。
 *
 * server 集合可以在运行期整体替换：`applyServers` 只重连定义变化的条目，
 * `reconnect` 强制重连单个 server。单个 server 失败保留在 `servers` 摘要里，
 * 不把 MCP 变成 host 启动或单条消息的前置条件。
 */
import {
  type McpCallToolResult,
  McpClient,
  McpError,
  McpStdioTransport,
  McpStreamableHttpTransport,
  type McpToolList,
} from "@answra/mcp";
import type { McpServerDefinition } from "@answra/shared/schema";
import type { AnyToolEntry } from "../contracts";
import { mcpServerDefinitionKey } from "./definitionKey";
import { createMcpToolEntry, MCP_TOOL_TIMEOUT_MS } from "./entry";
import { mcpModelToolName, mcpToolId, uniqueModelToolName } from "./toolName";

/** 失败原因只保留首段，避免把整段堆栈堆进提示与状态行。 */
export const MCP_SERVER_ERROR_MAX_CHARS = 400;

export type McpServerStatus = "connected" | "failed";

export interface McpServerSummary {
  readonly id: string;
  readonly label?: string;
  /** 连接结果；失败也保留，调用方据此展示原因而不是只看日志。 */
  readonly status: McpServerStatus;
  readonly toolCount: number;
  /** 实际注册给模型的工具名（已按 allowedTools 过滤）；面板的 View tools 直接展示。 */
  readonly toolNames: readonly string[];
  readonly error?: string;
}

export interface McpToolCatalog {
  readonly entries: readonly AnyToolEntry[];
  readonly servers: readonly McpServerSummary[];
  /** 整体替换 server 集合；定义未变的 server 复用现有连接。 */
  applyServers(servers: readonly McpServerDefinition[]): Promise<void>;
  /** 强制重连单个 server；未应用的 id 直接报错。 */
  reconnect(serverId: string): Promise<McpServerSummary>;
  dispose(): Promise<void>;
}

/** catalog 需要的最小 client 端口；真实 `McpClient` 与测试 fake 都满足。 */
export interface McpCatalogClient {
  listTools(): Promise<McpToolList>;
  callTool(name: string, args: Readonly<Record<string, unknown>>): Promise<McpCallToolResult>;
  close(): Promise<void>;
}

export interface McpToolCatalogOptions {
  readonly servers: readonly McpServerDefinition[];
  readonly onStatus?: (message: string) => void;
  readonly requestTimeoutMs?: number;
  /** 测试注入：绕过真实进程/HTTP。 */
  readonly connect?: (server: McpServerDefinition) => Promise<McpCatalogClient>;
}

interface ConnectedSlot {
  readonly server: McpServerDefinition;
  readonly key: string;
  readonly client: McpCatalogClient;
  readonly tools: McpToolList;
}

interface FailedSlot {
  readonly server: McpServerDefinition;
  readonly key: string;
  readonly failure: string;
}

type Slot = ConnectedSlot | FailedSlot;

interface Projection {
  readonly entries: readonly AnyToolEntry[];
  readonly servers: readonly McpServerSummary[];
}

const EMPTY_PROJECTION: Projection = { entries: [], servers: [] };

export async function createMcpToolCatalog(
  options: McpToolCatalogOptions,
): Promise<McpToolCatalog> {
  const connect = options.connect ?? defaultConnect(options);
  let applied: readonly McpServerDefinition[] = [];
  let slots = new Map<string, Slot>();
  let projection: Projection = EMPTY_PROJECTION;

  const rebuild = (): void => {
    projection = buildProjection(applied, slots, options.onStatus);
  };

  const closeSlot = async (slot: Slot): Promise<void> => {
    if (!("client" in slot)) return;
    try {
      await slot.client.close();
    } catch (error) {
      options.onStatus?.(`MCP 连接关闭失败：${errorMessage(error)}`);
    }
  };

  const connectSlot = async (server: McpServerDefinition): Promise<Slot> => {
    const key = mcpServerDefinitionKey(server);
    let client: McpCatalogClient | undefined;
    try {
      client = await connect(server);
      const tools = await client.listTools();
      return { server, key, client, tools };
    } catch (error) {
      if (client !== undefined) await client.close().catch(() => undefined);
      // 失败原因写进摘要，由调用方统一投影；catalog 不直接输出，避免重复与打乱 TUI。
      return { server, key, failure: truncateError(error) };
    }
  };

  const applyServers = async (servers: readonly McpServerDefinition[]): Promise<void> => {
    const next = dedupeById(servers);
    const nextSlots = new Map<string, Slot>();
    const pending: Promise<void>[] = [];

    for (const server of next) {
      const key = mcpServerDefinitionKey(server);
      const existing = slots.get(server.id);
      if (existing !== undefined && existing.key === key) {
        nextSlots.set(server.id, existing);
        continue;
      }
      pending.push(
        (async () => {
          if (existing !== undefined) await closeSlot(existing);
          nextSlots.set(server.id, await connectSlot(server));
        })(),
      );
    }

    await Promise.all(pending);

    for (const [id, slot] of slots) {
      if (!nextSlots.has(id)) await closeSlot(slot);
    }

    applied = next;
    slots = nextSlots;
    rebuild();
  };

  const reconnect = async (serverId: string): Promise<McpServerSummary> => {
    const server = applied.find((candidate) => candidate.id === serverId);
    if (server === undefined) throw new Error(`MCP server 未应用：${serverId}`);
    const existing = slots.get(serverId);
    if (existing !== undefined) await closeSlot(existing);
    slots.set(serverId, await connectSlot(server));
    rebuild();
    const summary = projection.servers.find((candidate) => candidate.id === serverId);
    if (summary === undefined) throw new Error(`MCP server 摘要缺失：${serverId}`);
    return summary;
  };

  const catalog: McpToolCatalog = {
    get entries() {
      return projection.entries;
    },
    get servers() {
      return projection.servers;
    },
    applyServers,
    reconnect,
    async dispose() {
      const current = [...slots.values()];
      slots = new Map();
      applied = [];
      projection = EMPTY_PROJECTION;
      for (const slot of current) await closeSlot(slot);
    },
  };

  await applyServers(options.servers);
  return catalog;
}

/** 按输入顺序产出条目与摘要；模型工具名从空集合重新分配，保证重连前后稳定。 */
function buildProjection(
  servers: readonly McpServerDefinition[],
  slots: ReadonlyMap<string, Slot>,
  onStatus: McpToolCatalogOptions["onStatus"],
): Projection {
  const entries: AnyToolEntry[] = [];
  const summaries: McpServerSummary[] = [];
  const usedNames = new Set<string>();
  const usedIds = new Set<string>();

  for (const server of servers) {
    const slot = slots.get(server.id);
    if (slot === undefined) continue;
    if (!("client" in slot)) {
      summaries.push({
        id: server.id,
        ...(server.label === undefined ? {} : { label: server.label }),
        status: "failed",
        toolCount: 0,
        toolNames: [],
        error: slot.failure,
      });
      continue;
    }

    const tools = slot.tools;
    const allowed = server.allowedTools === undefined ? undefined : new Set(server.allowedTools);
    const missingAllowed =
      allowed === undefined
        ? []
        : [...allowed].filter((name) => !tools.tools.some((tool) => tool.name === name));
    if (missingAllowed.length > 0) {
      onStatus?.(
        `MCP server ${server.id} 未提供配置中的工具：${missingAllowed.join(", ")}；已跳过。`,
      );
    }

    let toolCount = 0;
    const toolNames: string[] = [];
    let invalidSchemas = 0;
    let duplicates = 0;
    for (const tool of tools.tools) {
      if (allowed !== undefined && !allowed.has(tool.name)) continue;
      if (tool.inputSchema.type !== "object") {
        invalidSchemas += 1;
        continue;
      }
      // server 不可信：同名工具重复出现时只保留第一个，避免注册表在 host 启动期抛错。
      const toolId = mcpToolId(server.id, tool.name);
      if (usedIds.has(toolId)) {
        duplicates += 1;
        continue;
      }
      usedIds.add(toolId);
      const baseName = mcpModelToolName(server.id, tool.name);
      const modelName = uniqueModelToolName(baseName, usedNames);
      usedNames.add(modelName);
      entries.push(createMcpToolEntry({ server, tool, client: slot.client, modelName }));
      toolNames.push(tool.name);
      toolCount += 1;
    }
    if (invalidSchemas > 0) {
      onStatus?.(
        `MCP server ${server.id} 有 ${invalidSchemas} 个工具缺少 object inputSchema；已跳过。`,
      );
    }
    if (duplicates > 0) {
      onStatus?.(`MCP server ${server.id} 有 ${duplicates} 个工具名重复；已跳过。`);
    }
    if (tools.ignored > 0) {
      onStatus?.(`MCP server ${server.id} 有 ${tools.ignored} 个工具结构不合法；已跳过。`);
    }
    summaries.push({
      id: server.id,
      ...(server.label === undefined ? {} : { label: server.label }),
      status: "connected",
      toolCount,
      toolNames,
    });
  }

  return { entries, servers: summaries };
}

function dedupeById(servers: readonly McpServerDefinition[]): readonly McpServerDefinition[] {
  const seen = new Set<string>();
  const unique: McpServerDefinition[] = [];
  for (const server of servers) {
    if (seen.has(server.id)) continue;
    seen.add(server.id);
    unique.push(server);
  }
  return unique;
}

function truncateError(error: unknown): string {
  const message = errorMessage(error);
  return message.length <= MCP_SERVER_ERROR_MAX_CHARS
    ? message
    : `${message.slice(0, MCP_SERVER_ERROR_MAX_CHARS)}…`;
}

function defaultConnect(
  options: McpToolCatalogOptions,
): (server: McpServerDefinition) => Promise<McpCatalogClient> {
  // 与工具条目声明的执行预算保持一致；否则 HTTP 默认 30s 会先于 60s 的工具超时触发。
  const requestTimeoutMs = options.requestTimeoutMs ?? MCP_TOOL_TIMEOUT_MS;
  return (target) => {
    if (target.transport === "stdio") {
      if (target.command === undefined) {
        throw new McpError("transport", `MCP server ${target.id} 缺少 command`);
      }
      return McpClient.connect({
        transport: new McpStdioTransport({
          command: target.command,
          ...(target.args === undefined ? {} : { args: target.args }),
          ...(target.env === undefined ? {} : { env: target.env }),
          ...(target.cwd === undefined ? {} : { cwd: target.cwd }),
          onStderr: (line) => options.onStatus?.(`[mcp:${target.id}] ${line}`),
        }),
        requestTimeoutMs,
        onProtocolVersion: (version) =>
          options.onStatus?.(`MCP server ${target.id} 协商协议版本 ${version}。`),
      });
    }
    if (target.url === undefined) {
      throw new McpError("transport", `MCP server ${target.id} 缺少 url`);
    }
    return McpClient.connect({
      transport: new McpStreamableHttpTransport({
        url: target.url,
        ...(target.headers === undefined ? {} : { headers: target.headers }),
        requestTimeoutMs,
      }),
      requestTimeoutMs,
      onProtocolVersion: (version) =>
        options.onStatus?.(`MCP server ${target.id} 协商协议版本 ${version}。`),
    });
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
