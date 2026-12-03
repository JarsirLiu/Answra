/**
 * CLI 的 MCP 运行时：按工作区读取全局与项目 `mcp.json`，建立连接目录并在配置变化时重载。
 *
 * 每个工作区只保留一份连接，TUI 与远程 host 共用这批工具条目；
 * 配置缺失、单文件损坏、单条非法或单个 server 连接失败都只产出诊断，
 * 不阻塞 CLI 启动，也不阻塞下一次消息发送。
 *
 * `/mcp` 面板通过 `snapshot` 读取最近一次加载结果，通过 `reconnect` / `setEnabled`
 * 修改单个 server；启停只写项目层的 `disabled` 列表，不复制 server 定义。
 */
import {
  type AnyToolEntry,
  createMcpToolCatalog,
  findProjectRoot,
  type McpCatalogClient,
  type McpServerSummary,
  type McpToolCatalog,
  mcpServerDefinitionKey,
} from "@answra/agent/composition";
import {
  projectMcpConfigPath,
  readMcpConfig,
  resolveDefaultMcpConfigPath,
  updateDisabledMcpServers,
} from "@answra/config";
import {
  type McpServerConfig,
  type McpServerDefinition,
  type McpServerSkip,
  mergeMcpServers,
  type ParsedMcpDocument,
  resolveMcpServers,
} from "@answra/shared/schema";
import type {
  McpRefreshResult,
  McpRuntime,
  McpServerEndpoint,
  McpServerSource,
  McpServerView,
  McpSnapshot,
  McpUpdateResult,
} from "../mcp/contracts";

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
  snapshot: McpSnapshot;
  /** 最近一次成功读取的合并配置与来源信息；重连后据此重建快照。 */
  merged: readonly McpServerConfig[];
  projectIds: ReadonlySet<string>;
  projectDisabled: ReadonlySet<string>;
  skipped: ReadonlyMap<string, McpServerSkip>;
  globalPath: string;
  projectPath: string;
  configDiagnostics: readonly string[];
}

interface ReloadResult {
  readonly entries: readonly AnyToolEntry[];
  readonly changed: boolean;
  readonly diagnostics: readonly string[];
  readonly snapshot: McpSnapshot;
}

export function createCliMcpRuntime(options: CliMcpRuntimeOptions): McpRuntime {
  const workspaces = new Map<string, WorkspaceState>();

  const ensure = (workspaceRoot: string): WorkspaceState => {
    const existing = workspaces.get(workspaceRoot);
    if (existing !== undefined) return existing;
    const created: WorkspaceState = {
      applied: [],
      reported: "",
      queue: Promise.resolve(),
      snapshot: EMPTY_SNAPSHOT,
      merged: [],
      projectIds: new Set(),
      projectDisabled: new Set(),
      skipped: new Map(),
      globalPath: "",
      projectPath: "",
      configDiagnostics: [],
    };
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
          snapshot: result.snapshot,
        } satisfies McpRefreshResult;
      });
    },
    async snapshot(workspaceRoot) {
      return ensure(workspaceRoot).snapshot;
    },
    reconnect(workspaceRoot, target) {
      const state = ensure(workspaceRoot);
      return enqueue(state, async () => reconnectTarget(state, target));
    },
    setEnabled(workspaceRoot, serverId, enabled) {
      const state = ensure(workspaceRoot);
      return enqueue(state, async () => {
        const server = state.snapshot.servers.find((item) => item.id === serverId);
        if (server === undefined) throw new Error(`MCP server 不存在：${serverId}`);
        if (enabled && !server.toggleable) {
          throw new Error(`MCP server ${serverId} 在配置中禁用，请编辑 ${server.configPath}`);
        }
        if (state.projectPath === "") throw new Error(`MCP server 尚未加载：${serverId}`);
        await updateDisabledMcpServers(state.projectPath, (current) =>
          enabled ? current.filter((id) => id !== serverId) : [...current, serverId],
        );
        state.reported = "";
        const result = await reload(workspaceRoot, state, options);
        return {
          entries: result.entries,
          changed: true,
          diagnostics: result.diagnostics,
          snapshot: result.snapshot,
        } satisfies McpUpdateResult;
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

  const paths = await resolvePaths(workspaceRoot, options);
  const configDiagnostics: string[] = [];
  const global = await readLayer(paths.globalPath, status, configDiagnostics);
  const project =
    paths.projectPath === paths.globalPath
      ? EMPTY_LAYER
      : await readLayer(paths.projectPath, status, configDiagnostics);
  diagnostics.push(...configDiagnostics);

  // 已连上服务时，读盘失败更可能是文件正在写入：保留上一份可用连接，等下次重试。
  if ((global.failed || project.failed) && state.applied.length > 0) {
    state.snapshot = { servers: state.snapshot.servers, diagnostics: configDiagnostics };
    return {
      entries: state.catalog?.entries ?? [],
      changed: false,
      diagnostics,
      snapshot: state.snapshot,
    };
  }

  const merged = mergeMcpServers(global.document?.servers ?? [], {
    servers: project.document?.servers ?? [],
    removed: project.document?.removed ?? [],
  });
  const projectDisabled = new Set(project.document?.disabled ?? []);
  const resolved = resolveMcpServers(merged, options.environment, projectDisabled);
  const skipped = new Map(resolved.disabled.map((item) => [item.id, item]));
  for (const item of resolved.disabled) {
    if (item.kind === "disabled") continue;
    const line = `MCP server ${item.id} 已跳过：${item.reason}`;
    diagnostics.push(line);
    status(line);
  }

  const projectIds = new Set((project.document?.servers ?? []).map((server) => server.id));
  state.merged = merged;
  state.projectIds = projectIds;
  state.projectDisabled = projectDisabled;
  state.skipped = skipped;
  state.globalPath = paths.globalPath;
  state.projectPath = paths.projectPath;
  state.configDiagnostics = configDiagnostics;

  const changed = !sameDefinitions(state.applied, resolved.servers);
  if (changed) {
    if (resolved.servers.length === 0) {
      await state.catalog?.dispose();
      state.catalog = undefined;
      state.applied = [];
    } else if (state.catalog === undefined) {
      state.catalog = await createMcpToolCatalog({
        servers: resolved.servers,
        onStatus: (line) => state.sink?.(line),
        ...(options.connect === undefined ? {} : { connect: options.connect }),
      });
      state.applied = resolved.servers;
    } else {
      await state.catalog.applyServers(resolved.servers);
      state.applied = resolved.servers;
    }
  }

  state.snapshot = buildSnapshot(state, configDiagnostics);
  for (const summary of state.catalog?.servers ?? []) {
    const name = summary.label === undefined ? summary.id : `${summary.id}（${summary.label}）`;
    if (summary.status === "connected") {
      status(`MCP server ${name} 已连接，提供 ${summary.toolCount} 个工具。`);
      continue;
    }
    const line = `MCP server ${name} 连接失败：${summary.error ?? "未知错误"}`;
    diagnostics.push(line);
    status(line);
  }

  return { entries: state.catalog?.entries ?? [], changed, diagnostics, snapshot: state.snapshot };
}

async function reconnectTarget(state: WorkspaceState, target: string): Promise<McpUpdateResult> {
  const catalog = state.catalog;
  if (catalog === undefined) throw new Error("当前没有可重连的 MCP server");

  const targetIds =
    target === "all"
      ? catalog.servers.filter((server) => server.status === "failed").map((server) => server.id)
      : [target];
  if (targetIds.length === 0) {
    return {
      entries: catalog.entries,
      changed: false,
      diagnostics: ["没有连接失败的 MCP server"],
      snapshot: state.snapshot,
    };
  }

  const diagnostics: string[] = [];
  for (const id of targetIds) {
    const view = state.snapshot.servers.find((server) => server.id === id);
    if (view === undefined) throw new Error(`MCP server 不存在：${id}`);
    if (view.status === "disabled") {
      if (target === "all") continue;
      throw new Error(`MCP server ${id} 已禁用，先启用再重连`);
    }
    if (!catalog.servers.some((server) => server.id === id)) {
      if (target === "all") continue;
      throw new Error(`MCP server ${id} 未能加载：${view.reason ?? "配置不可用"}`);
    }
    const summary: McpServerSummary = await catalog.reconnect(id);
    if (summary.status === "failed") {
      diagnostics.push(`MCP server ${id} 重连失败：${summary.error ?? "未知错误"}`);
    }
  }

  state.snapshot = buildSnapshot(state, state.configDiagnostics);
  return {
    entries: catalog.entries,
    changed: true,
    diagnostics,
    snapshot: state.snapshot,
  };
}

function buildSnapshot(state: WorkspaceState, diagnostics: readonly string[]): McpSnapshot {
  const summaries = new Map(
    (state.catalog?.servers ?? []).map((summary) => [summary.id, summary] as const),
  );
  const servers = state.merged.map((config) => {
    const summary = summaries.get(config.id);
    const skipped = state.skipped.get(config.id);
    const source: McpServerSource = state.projectIds.has(config.id) ? "project" : "global";
    const configPath = source === "project" ? state.projectPath : state.globalPath;
    const base = {
      id: config.id,
      ...(config.label === undefined ? {} : { label: config.label }),
      source,
      enabled: config.enabled,
      toolCount: summary?.toolCount ?? 0,
      toolNames: summary?.toolNames ?? [],
      endpoint: endpointOf(config),
      configPath,
    };
    if (skipped?.kind === "disabled" || !config.enabled) {
      return {
        ...base,
        status: "disabled",
        toggleable: config.enabled,
        ...(skipped === undefined
          ? { reason: "配置中已禁用（enabled=false）" }
          : { reason: skipped.reason }),
      } satisfies McpServerView;
    }
    if (skipped !== undefined) {
      return {
        ...base,
        status: "failed",
        toggleable: true,
        reason: skipped.reason,
      } satisfies McpServerView;
    }
    if (summary === undefined) {
      return {
        ...base,
        status: "failed",
        toggleable: true,
        reason: "尚未连接",
      } satisfies McpServerView;
    }
    return {
      ...base,
      status: summary.status,
      toggleable: true,
      ...(summary.error === undefined ? {} : { reason: sanitizeError(summary.error) }),
    } satisfies McpServerView;
  });
  return { servers, diagnostics };
}

function endpointOf(config: McpServerConfig): McpServerEndpoint {
  if (config.transport === "stdio") {
    return { kind: "stdio", command: config.command, args: config.args ?? [] };
  }
  return { kind: "http", origin: originOf(config.url) };
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "无效 URL";
  }
}

/** 错误文本里可能带展开后的 URL；只保留 origin，避免把 query 里的凭据打到屏幕上。 */
function sanitizeError(message: string): string {
  return message.replace(/https?:\/\/[^\s"'<>]+/g, (raw) => {
    try {
      return new URL(raw).origin;
    } catch {
      return "[url]";
    }
  });
}

async function resolvePaths(
  workspaceRoot: string,
  options: CliMcpRuntimeOptions,
): Promise<{ globalPath: string; projectPath: string }> {
  const globalPath = options.globalConfigPath ?? resolveDefaultMcpConfigPath();
  const projectPath =
    options.projectConfigPath !== undefined
      ? await options.projectConfigPath(workspaceRoot)
      : projectMcpConfigPath(await findProjectRoot(workspaceRoot));
  return { globalPath, projectPath };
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
const EMPTY_SNAPSHOT: McpSnapshot = { servers: [], diagnostics: [] };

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
