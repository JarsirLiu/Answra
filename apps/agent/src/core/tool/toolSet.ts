/** 工具授权投影：按授权 id 选择条目，并包装成 AI SDK ToolSet；不持有注册状态。 */
import { jsonSchema, type ToolSet, tool } from "ai";
import {
  type AnyToolEntry,
  isModelToolExecution,
  type ModelToolExecution,
  type ToolAuthorization,
  type ToolId,
  type ToolSessionContext,
  type ToolWorkerPaths,
} from "./contracts";
import { executeToolCall } from "./executor/executeToolCall";

export interface AuthorizedToolSetInput {
  readonly entries: readonly AnyToolEntry[];
  readonly authorization: ToolAuthorization;
  readonly context: ToolSessionContext;
  /** 注册表级默认 worker 路径；会话上下文优先。 */
  readonly workerPaths?: ToolWorkerPaths;
}

export function createAuthorizedToolSet({
  entries,
  authorization,
  context,
  workerPaths: defaultWorkerPaths,
}: AuthorizedToolSetInput): ToolSet {
  const tools: ToolSet = {};
  const workerPaths = context.workerPaths ?? defaultWorkerPaths;
  const optional = new Set<ToolId>(authorization.optionalGroups ?? []);
  const byId = new Map<ToolId, AnyToolEntry>();
  for (const entry of entries) byId.set(entry.id, entry);

  const added = new Set<ToolId>();
  const add = (entry: AnyToolEntry) => {
    if (added.has(entry.id)) return;
    if (tools[entry.metadata.name]) throw new Error(`工具名重复：${entry.metadata.name}`);
    added.add(entry.id);
    tools[entry.metadata.name] = createModelTool(entry, context, workerPaths);
  };

  for (const id of authorization.tools) {
    if (id.endsWith(":*")) {
      const prefix = id.slice(0, -1);
      const matches = entries.filter((entry) => entry.id.startsWith(prefix));
      if (matches.length === 0 && !optional.has(id)) {
        throw new Error(`工具组为空：${id}`);
      }
      for (const entry of matches) add(entry);
      continue;
    }
    const entry = byId.get(id);
    if (entry === undefined) throw new Error(`工具未注册：${id}`);
    add(entry);
  }
  return tools;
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
