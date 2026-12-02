/**
 * CLI 的 MCP 工具入口：按工作区读取全局与项目 `mcp.json`，合并后建立连接目录。
 *
 * 每个工作区只连一次，TUI host 与 remote host 共用同一批条目；
 * 配置缺失、单文件损坏或单条非法都只输出状态，不阻塞 CLI 启动。
 */
import {
  type AnyToolEntry,
  createMcpToolCatalog,
  findProjectRoot,
  type McpCatalogClient,
  type McpToolCatalog,
} from "@answra/agent/composition";
import { projectMcpConfigPath, readMcpConfig, resolveDefaultMcpConfigPath } from "@answra/config";
import {
  type McpServerDefinition,
  mergeMcpServers,
  type ParsedMcpDocument,
  resolveMcpServers,
} from "@answra/shared/schema";

export interface CliMcpToolsOptions {
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly onStatus?: (message: string) => void;
  /** 测试注入；缺省为共享配置目录下的 `mcp.json`。 */
  readonly globalConfigPath?: string;
  /** 测试注入；缺省为项目根 `.answra/mcp.json`。 */
  readonly projectConfigPath?: (workspaceRoot: string) => Promise<string>;
  /** 测试注入：绕过真实进程/HTTP。 */
  readonly connect?: (server: McpServerDefinition) => Promise<McpCatalogClient>;
}

/** 按工作区惰性加载；同一进程内重复调用复用同一份连接。 */
export interface CliMcpTools {
  load(workspaceRoot: string): Promise<readonly AnyToolEntry[]>;
  dispose(): Promise<void>;
}

export function createCliMcpTools(options: CliMcpToolsOptions): CliMcpTools {
  const catalogs = new Map<string, Promise<McpToolCatalog | undefined>>();

  return {
    load(workspaceRoot) {
      let pending = catalogs.get(workspaceRoot);
      if (pending === undefined) {
        pending = loadCatalog(workspaceRoot, options);
        catalogs.set(workspaceRoot, pending);
      }
      return pending.then((catalog) => catalog?.entries ?? []);
    },
    async dispose() {
      const settled = await Promise.allSettled([...catalogs.values()]);
      catalogs.clear();
      for (const result of settled) {
        if (result.status === "fulfilled") await result.value?.dispose();
      }
    },
  };
}

async function loadCatalog(
  workspaceRoot: string,
  options: CliMcpToolsOptions,
): Promise<McpToolCatalog | undefined> {
  const globalPath = options.globalConfigPath ?? resolveDefaultMcpConfigPath();
  const projectPath =
    options.projectConfigPath !== undefined
      ? await options.projectConfigPath(workspaceRoot)
      : projectMcpConfigPath(await findProjectRoot(workspaceRoot));

  const global = await readLayer(globalPath, options.onStatus);
  const project =
    projectPath === globalPath ? null : await readLayer(projectPath, options.onStatus);

  const servers = mergeMcpServers(global?.servers ?? [], {
    servers: project?.servers ?? [],
    removed: project?.removed ?? [],
  });
  if (servers.length === 0) return undefined;

  const resolved = resolveMcpServers(servers, options.environment);
  for (const disabled of resolved.disabled) {
    options.onStatus?.(`MCP server ${disabled.id} 已禁用：${disabled.reason}`);
  }
  if (resolved.servers.length === 0) return undefined;

  try {
    const catalog = await createMcpToolCatalog({
      servers: resolved.servers,
      ...(options.onStatus === undefined ? {} : { onStatus: options.onStatus }),
      ...(options.connect === undefined ? {} : { connect: options.connect }),
    });
    for (const summary of catalog.servers) {
      const name = summary.label === undefined ? summary.id : `${summary.id}（${summary.label}）`;
      options.onStatus?.(`MCP server ${name} 已连接，提供 ${summary.toolCount} 个工具。`);
    }
    return catalog;
  } catch (error) {
    options.onStatus?.(`MCP 工具目录初始化失败：${errorMessage(error)}；已跳过 MCP。`);
    return undefined;
  }
}

/** 单个文件损坏只影响该层；另一层仍可继续使用。 */
async function readLayer(
  filePath: string,
  onStatus: CliMcpToolsOptions["onStatus"],
): Promise<ParsedMcpDocument | null> {
  try {
    const document = await readMcpConfig(filePath);
    if (document === null) return null;
    for (const diagnostic of document.diagnostics) {
      onStatus?.(
        `MCP 配置 ${filePath} 的 ${diagnostic.path} 无效：${diagnostic.message}；已忽略该条目。`,
      );
    }
    return document;
  } catch (error) {
    onStatus?.(`读取 MCP 配置失败：${filePath}：${errorMessage(error)}；已忽略该文件。`);
    return null;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
