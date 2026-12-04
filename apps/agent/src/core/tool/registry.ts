/** 工具启动期静态注册表：注册、查询、按授权 id 生成 AI SDK ToolSet。 */
import { jsonSchema, type ToolSet, tool } from "ai";
import {
  type AnyToolEntry,
  isModelToolExecution,
  type ModelToolExecution,
  type ToolEntry,
  type ToolId,
  type ToolWorkerPaths,
} from "./contracts";
import { executeToolCall } from "./executor/executeToolCall";

export interface ToolSessionContext {
  readonly signal: AbortSignal;
  readonly workspaceRoot: string | null;
  readonly runId: string;
  readonly sessionId: string;
  readonly workerPaths?: ToolWorkerPaths;
  /** 单次工具调用的增量输出回调；由 Agent 层接到事件日志。 */
  readonly onToolOutput?: (toolCallId: string, delta: string) => void;
}

/** 工具授权选择：显式区分“必须存在”的工具与“允许为空”的组。 */
export interface ToolAuthorization {
  readonly tools: readonly ToolId[];
  /** 允许展开为空的组（如运行期才发现的 MCP server）；未声明的组为空仍视为配置错误。 */
  readonly optionalGroups?: readonly ToolId[];
}

export interface ToolRegistryOptions {
  readonly workerPaths?: ToolWorkerPaths;
}

export class ToolRegistry {
  private readonly entries = new Map<ToolId, AnyToolEntry>();
  private readonly workerPaths: ToolWorkerPaths | undefined;

  constructor(options: ToolRegistryOptions = {}) {
    this.workerPaths = options.workerPaths;
  }

  register<Input, Output>(entry: ToolEntry<Input, Output>): void {
    if (this.entries.has(entry.id)) throw new Error(`工具已注册：${entry.id}`);
    this.entries.set(entry.id, entry);
  }

  /** 只从注册表摘除，不释放条目持有的连接；连接生命周期由注册方管理。 */
  unregister(id: ToolId): void {
    this.entries.delete(id);
  }

  list(): readonly AnyToolEntry[] {
    return [...this.entries.values()];
  }

  require(id: ToolId): AnyToolEntry {
    const entry = this.entries.get(id);
    if (!entry) throw new Error(`工具未注册：${id}`);
    return entry;
  }

  /** 关闭注册表并释放工具持有的进程、会话等长生命周期资源。 */
  async dispose(): Promise<void> {
    const entries = [...this.entries.values()];
    this.entries.clear();
    await Promise.all(entries.map((entry) => entry.dispose?.()));
  }

  authorize(
    { tools: ids, optionalGroups }: ToolAuthorization,
    context: ToolSessionContext,
  ): ToolSet {
    const tools: ToolSet = {};
    const workerPaths = context.workerPaths ?? this.workerPaths;
    const optional = new Set<ToolId>(optionalGroups ?? []);
    const added = new Set<ToolId>();
    const add = (entry: AnyToolEntry) => {
      if (added.has(entry.id)) return;
      if (tools[entry.metadata.name]) throw new Error(`工具名重复：${entry.metadata.name}`);
      added.add(entry.id);
      tools[entry.metadata.name] = createModelTool(entry, context, workerPaths);
    };

    for (const id of ids) {
      if (id.endsWith(":*")) {
        const prefix = id.slice(0, -1);
        const matches = this.list().filter((entry) => entry.id.startsWith(prefix));
        if (matches.length === 0 && !optional.has(id)) {
          throw new Error(`工具组为空：${id}`);
        }
        for (const entry of matches) add(entry);
        continue;
      }
      add(this.require(id));
    }
    return tools;
  }
}

function createModelTool(
  entry: AnyToolEntry,
  context: ToolSessionContext,
  workerPaths: ToolWorkerPaths | undefined,
) {
  return tool({
    description: entry.metadata.description,
    inputSchema: jsonSchema(entry.inputSchema),
    execute: async (input: unknown, options): Promise<ModelToolExecution> => {
      const result = await executeToolCall(entry, input, {
        toolCallId: options.toolCallId,
        signal: options.abortSignal
          ? AbortSignal.any([context.signal, options.abortSignal])
          : context.signal,
        workspaceRoot: context.workspaceRoot,
        runId: context.runId,
        sessionId: context.sessionId,
        ...(workerPaths ? { workerPaths } : {}),
        ...(context.onToolOutput
          ? {
              onOutput: (delta: string) => {
                context.onToolOutput?.(options.toolCallId, delta);
              },
            }
          : {}),
      });
      if (result.success) {
        return {
          success: true,
          output: entry.exposeOutput ? result.output : result.modelContent,
          modelContent: result.modelContent,
        };
      }
      return {
        success: false,
        ...(result.output === undefined ? {} : { output: result.output }),
        modelContent: result.modelContent,
        error: result.error,
      };
    },
    toModelOutput: ({ output }) => ({
      type: "text",
      value: isModelToolExecution(output) ? output.modelContent : modelOutput(entry, output),
    }),
  });
}

function modelOutput(entry: AnyToolEntry, output: unknown): string {
  if (typeof output === "string") return output;
  return entry.formatModelContent?.(output) ?? JSON.stringify(output) ?? String(output);
}
