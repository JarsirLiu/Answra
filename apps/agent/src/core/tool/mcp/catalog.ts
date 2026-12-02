/**
 * MCP 工具目录：按 server 建立连接、发现 tools、生成 Agent 工具条目并统一释放。
 *
 * 单个 server 失败只跳过它并输出状态；不把 MCP 变成 host 启动的前置条件。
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
import { createMcpToolEntry, MCP_TOOL_TIMEOUT_MS } from "./entry";
import { mcpModelToolName, mcpToolId, uniqueModelToolName } from "./toolName";

export interface McpServerSummary {
  readonly id: string;
  readonly label?: string;
  readonly toolCount: number;
}

export interface McpToolCatalog {
  readonly entries: readonly AnyToolEntry[];
  readonly servers: readonly McpServerSummary[];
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

interface ConnectedServer {
  readonly server: McpServerDefinition;
  readonly client: McpCatalogClient;
  readonly tools: McpToolList;
}

export async function createMcpToolCatalog(
  options: McpToolCatalogOptions,
): Promise<McpToolCatalog> {
  const clients: McpCatalogClient[] = [];
  const connected = await Promise.all(
    options.servers.map((server) => connectServer(server, options, clients)),
  );

  const entries: AnyToolEntry[] = [];
  const summaries: McpServerSummary[] = [];
  const usedNames = new Set<string>();
  const usedIds = new Set<string>();

  for (const result of connected) {
    if (result === null) continue;
    const { server, client, tools } = result;
    const allowed = server.allowedTools === undefined ? undefined : new Set(server.allowedTools);
    const missingAllowed =
      allowed === undefined
        ? []
        : [...allowed].filter((name) => !tools.tools.some((tool) => tool.name === name));
    if (missingAllowed.length > 0) {
      options.onStatus?.(
        `MCP server ${server.id} 未提供配置中的工具：${missingAllowed.join(", ")}；已跳过。`,
      );
    }

    let toolCount = 0;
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
      entries.push(createMcpToolEntry({ server, tool, client, modelName }));
      toolCount += 1;
    }
    if (invalidSchemas > 0) {
      options.onStatus?.(
        `MCP server ${server.id} 有 ${invalidSchemas} 个工具缺少 object inputSchema；已跳过。`,
      );
    }
    if (duplicates > 0) {
      options.onStatus?.(`MCP server ${server.id} 有 ${duplicates} 个工具名重复；已跳过。`);
    }
    if (tools.ignored > 0) {
      options.onStatus?.(`MCP server ${server.id} 有 ${tools.ignored} 个工具结构不合法；已跳过。`);
    }
    summaries.push({
      id: server.id,
      ...(server.label === undefined ? {} : { label: server.label }),
      toolCount,
    });
  }

  return {
    entries,
    servers: summaries,
    async dispose() {
      const results = await Promise.allSettled(clients.map((client) => client.close()));
      for (const result of results) {
        if (result.status === "rejected") {
          options.onStatus?.(`MCP 连接关闭失败：${errorMessage(result.reason)}`);
        }
      }
    },
  };
}

async function connectServer(
  server: McpServerDefinition,
  options: McpToolCatalogOptions,
  clients: McpCatalogClient[],
): Promise<ConnectedServer | null> {
  let client: McpCatalogClient | undefined;
  try {
    client = await (options.connect ?? defaultConnect(options))(server);
    const tools = await client.listTools();
    clients.push(client);
    return { server, client, tools };
  } catch (error) {
    if (client !== undefined) {
      await client.close().catch(() => undefined);
    }
    options.onStatus?.(`MCP server ${server.id} 连接失败：${errorMessage(error)}；已跳过。`);
    return null;
  }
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
