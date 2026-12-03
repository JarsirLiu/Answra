/**
 * CLI 的 MCP 运行时：按工作区读取全局与项目 `mcp.json`，建立连接目录并在配置变化时重载。
 *
 * 每个工作区只保留一份连接，TUI 与远程 host 共用这批工具条目；
 * 配置缺失、单文件损坏、单条非法或单个 server 连接失败都只产出诊断，
 * 不阻塞 CLI 启动，也不阻塞下一次消息发送。
 */
import {
  type AnyToolEntry,
  createMcpToolCatalog,
  findProjectRoot,
  type McpCatalogClient,
  type McpToolCatalog,
  mcpServerDefinitionKey,
} from "@answra/agent/composition";
import { projectMcpConfigPath, readMcpConfig, resolveDefaultMcpConfigPath } from "@answra/config";
import {
  type McpServerDefinition,
  mergeMcpServers,
  type ParsedMcpDocument,
  resolveMcpServers,
} from "@answra/shared/schema";
import type { McpRefreshResult, McpRuntime } from "../mcp/contracts";

export interface CliMcpRuntimeOptions {
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** 只用于启动期状态输出；TUI 启动后的结果走重载诊断。 */
  readonly onStatus?: (message: string) => void;
  /** 测试注入；缺省为共享配置目录下的 `mcp.json`。 */
  readonly globalConfigPath?: string;
  /** 测试注入；缺省为项目根 `.answra/mcp.json`。 */
  readonly projectConfigPath?: (workspaceRoot: string) => Promise<string>;
  /** 测试注入：绕过真实进程/HTTP。 */
  readonly connect?: (server: McpServerDefinition) => Promise<McpCatalogClient>;
}

interface WorkspaceState {
  applied: readonly McpServerDefinition[];
  catalog?: McpToolCatalog;
  /** 启动期状态出口；重载期间为 undefined，避免直写 stderr 打乱 TUI。 */
  sink?: (message: string) => void;
  /** 上一次已提示过的诊断；同样的错误不逐条消息重复打扰。 */
  reported: string;
  /** 所有读取与重连串行执行，避免两次重载交错关闭连接。 */
  queue: Promise<unknown>;
}

interface ReloadResult {
  readonly entries: readonly AnyToolEntry[];
  readonly changed: boolean;
  readonly diagnostics: readonly string[];
}

export function createCliMcpRuntime(options: CliMcpRuntimeOptions): McpRuntime {
  const workspaces = new Map<string, WorkspaceState>();

  const ensure = (workspaceRoot: string): WorkspaceState => {
    const existing = workspaces.get(workspaceRoot);
    if (existing !== undefined) return existing;
    const created: WorkspaceState = { applied: [], reported: "", queue: Promise.resolve() };
    workspaces.set(workspaceRoot, created);
    return created;
  };

  return {
    load(workspaceRoot) {
      const state = ensure(workspaceRoot);
      return enqueue(state, async () => {
        state.sink = (message) => options.onStatus?.(message);
        try {
          return (await reload(workspaceRoot, state, options)).entries;
        } finally {
          state.sink = undefined;
        }
      });
    },
    refresh(workspaceRoot) {
      const state = ensure(workspaceRoot);
      return enqueue(state, async () => {
        state.sink = undefined;
        const result = await reload(workspaceRoot, state, options);
        const key = result.diagnostics.join("\n");
        const diagnostics = key === state.reported ? [] : result.diagnostics;
        state.reported = key;
        return {
          entries: result.entries,
          changed: result.changed,
          diagnostics,
        } satisfies McpRefreshResult;
      });
    },
    async dispose() {
      const states = [...workspaces.values()];
      workspaces.clear();
      for (const state of states) {
        await state.queue.catch(() => undefined);
        await state.catalog?.dispose();
        state.catalog = undefined;
      }
    },
  };
}

/** 同一工作区的读取与重连串行；失败不污染后续操作。 */
function enqueue<T>(state: WorkspaceState, task: () => Promise<T>): Promise<T> {
  const run = state.queue.then(task, task);
  state.queue = run.catch(() => undefined);
  return run;
}

async function reload(
  workspaceRoot: string,
  state: WorkspaceState,
  options: CliMcpRuntimeOptions,
): Promise<ReloadResult> {
  const diagnostics: string[] = [];
  const status = (line: string): void => {
    state.sink?.(line);
  };

  const globalPath = options.globalConfigPath ?? resolveDefaultMcpConfigPath();
  const projectPath =
    options.projectConfigPath !== undefined
      ? await options.projectConfigPath(workspaceRoot)
      : projectMcpConfigPath(await findProjectRoot(workspaceRoot));

  const global = await readLayer(globalPath, status, diagnostics);
  const project =
    projectPath === globalPath ? EMPTY_LAYER : await readLayer(projectPath, status, diagnostics);

  // 已连上服务时，读盘失败更可能是文件正在写入：保留上一份可用连接，等下次重试。
  if ((global.failed || project.failed) && state.applied.length > 0) {
    return { entries: state.catalog?.entries ?? [], changed: false, diagnostics };
  }

  const merged = mergeMcpServers(global.document?.servers ?? [], {
    servers: project.document?.servers ?? [],
    removed: project.document?.removed ?? [],
  });
  const resolved = resolveMcpServers(merged, options.environment);
  for (const disabled of resolved.disabled) {
    const line = `MCP server ${disabled.id} 已禁用：${disabled.reason}`;
    diagnostics.push(line);
    status(line);
  }

  if (sameDefinitions(state.applied, resolved.servers)) {
    return { entries: state.catalog?.entries ?? [], changed: false, diagnostics };
  }

  if (resolved.servers.length === 0) {
    await state.catalog?.dispose();
    state.catalog = undefined;
    state.applied = [];
    return { entries: [], changed: true, diagnostics };
  }

  if (state.catalog === undefined) {
    state.catalog = await createMcpToolCatalog({
      servers: resolved.servers,
      onStatus: (line) => state.sink?.(line),
      ...(options.connect === undefined ? {} : { connect: options.connect }),
    });
  } else {
    await state.catalog.applyServers(resolved.servers);
  }
  state.applied = resolved.servers;

  for (const summary of state.catalog.servers) {
    const name = summary.label === undefined ? summary.id : `${summary.id}（${summary.label}）`;
    if (summary.status === "connected") {
      status(`MCP server ${name} 已连接，提供 ${summary.toolCount} 个工具。`);
      continue;
    }
    const line = `MCP server ${name} 连接失败：${summary.error ?? "未知错误"}`;
    diagnostics.push(line);
    status(line);
  }

  return { entries: state.catalog.entries, changed: true, diagnostics };
}

/** 单个文件损坏只影响该层；另一层仍可继续使用。 */
async function readLayer(
  filePath: string,
  status: (message: string) => void,
  diagnostics: string[],
): Promise<LayerRead> {
  try {
    const document = await readMcpConfig(filePath);
    if (document === null) return { document: null, failed: false };
    for (const diagnostic of document.diagnostics) {
      const line = `MCP 配置 ${filePath} 的 ${diagnostic.path} 无效：${diagnostic.message}；已忽略该条目。`;
      diagnostics.push(line);
      status(line);
    }
    return { document, failed: false };
  } catch (error) {
    const line = `读取 MCP 配置失败：${filePath}：${errorMessage(error)}；已忽略该文件。`;
    diagnostics.push(line);
    status(line);
    return { document: null, failed: true };
  }
}

interface LayerRead {
  readonly document: ParsedMcpDocument | null;
  readonly failed: boolean;
}

const EMPTY_LAYER: LayerRead = { document: null, failed: false };

function sameDefinitions(
  left: readonly McpServerDefinition[],
  right: readonly McpServerDefinition[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((server, index) => {
    const other = right[index];
    if (other === undefined || other.id !== server.id) return false;
    return mcpServerDefinitionKey(server) === mcpServerDefinitionKey(other);
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
