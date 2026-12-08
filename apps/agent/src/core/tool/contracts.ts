/** Agent 工具的唯一契约：静态身份、能力元数据、输入 schema 与单次调用结果。 */
import type { JSONSchema7 } from "ai";

declare const toolIdBrand: unique symbol;
export type ToolId = string & { readonly [toolIdBrand]: true };

/** 只供 Agent 模块创建静态工具 ID；renderer 输入不经过该工厂。 */
export function toolId(value: string): ToolId {
  if (!value.trim()) throw new Error("工具 ID 不能为空");
  return value as ToolId;
}

/**
 * 模型请求对工具名的硬约束：ToolSet 的键会原样发给 provider，
 * provider 只接受字母、数字、下划线和连字符。本地校验让非法名字在启动期失败，
 * 而不是等模型请求返回 `tools[n].name` 这类晦涩错误。
 */
export const MODEL_TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;

export type ToolSideEffectScope =
  | "none"
  | "workspace"
  | "network"
  | "session"
  | "userInteraction"
  | "process";
export type ToolResultBudgetStrategy = "inline" | "truncate" | "artifact";

export interface ToolResultBudget {
  readonly strategy: ToolResultBudgetStrategy;
  /** 模型可见内容的最大字符数；按字符而非字节，避免多字节文本被提前截断。 */
  readonly maxModelChars: number;
  /** 模型可见内容的字节上限；与字符上限同时生效时先裁字节。 */
  readonly maxModelBytes?: number;
}

export interface ToolMetadata {
  /** 模型请求中使用的工具名，也是 ToolSet 的键。 */
  readonly name: string;
  readonly description: string;
  readonly readOnly: boolean;
  readonly destructive: boolean;
  readonly concurrentSafe: boolean;
  readonly sideEffectScope: ToolSideEffectScope;
  readonly timeoutMs: number;
  /** 工具模型可见内容的字节上限；执行器在 formatModelContent 投影后检查。 */
  readonly maxOutputBytes: number;
  readonly resultBudget: ToolResultBudget;
}

export interface ToolWorkerPaths {
  readonly grep?: string;
  readonly browser?: string;
}

export interface ToolContext {
  readonly toolCallId: string;
  readonly signal: AbortSignal;
  readonly workspaceRoot: string | null;
  readonly runId: string;
  readonly sessionId: string;
  readonly workerPaths?: ToolWorkerPaths;
  /** 长命令在结束前增量回报已产生的输出；只用于实时预览，不参与模型结果。 */
  readonly onOutput?: (delta: string) => void;
}

export type ToolFailureCode =
  | "invalid-input"
  | "timeout"
  | "aborted"
  | "handler-failed"
  | "operation-failed"
  | "output-too-large"
  | "unsupported-budget"
  | "unknown-tool";

/** handler 或 validateInput 主动报告的业务失败；基础设施错误仍向上抛。 */
export interface ToolHandlerFailure {
  readonly ok: false;
  readonly code: ToolFailureCode;
  readonly message: string;
}

/**
 * handler 正常返回、但结果本身代表失败（例如命令退出码非零）。
 * 与 `ToolHandlerFailure` 的区别：输出仍然有效，模型需要看到完整输出再判断下一步。
 */
export interface ToolResultFailure {
  readonly code: ToolFailureCode;
  readonly message: string;
}

/** 模型返回的一次工具调用；只描述 wire 形状，不携带工具实现。 */
export interface ModelToolCall {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly input: unknown;
}

/**
 * 模型调用了本次请求没有下发的工具。
 * 文案与 Claude Code 的 `tool_use_error` 一致；调用照常结束，不终止 Turn。
 */
export function unknownToolFailure(toolName: string): ToolResultFailure {
  return { code: "unknown-tool", message: `No such tool available: ${toolName}` };
}

/** 一次 ToolSet 授权所需的会话上下文；只带执行所需事实，不持有注册表。 */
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

export interface ToolSuccess<Output = unknown> {
  readonly success: true;
  readonly output: Output;
  readonly modelContent: string;
  readonly durationMs: number;
  readonly truncated: boolean;
}

export interface ToolFailure {
  readonly success: false;
  readonly error: ToolResultFailure;
  /** 返回给模型的工具结果文本；工具业务失败不是 AI SDK 执行异常。 */
  readonly modelContent: string;
  /** 结果失败时保留模型可见文本，供事件、持久化与 UI 展示；参数/基础设施失败没有。 */
  readonly output?: string;
  readonly durationMs: number;
}

export type ToolResult<Output = unknown> = ToolSuccess<Output> | ToolFailure;

/**
 * 注册表 `execute` 返回给 Agent 执行循环的结果。
 * 成功时 `output` 与事件一致；业务失败时 `output` 是模型可见文本，`error` 说明失败原因。
 */
export type ModelToolExecution =
  | { readonly success: true; readonly output: unknown; readonly modelContent: string }
  | {
      readonly success: false;
      readonly output?: string;
      readonly modelContent: string;
      readonly error: ToolResultFailure;
    };

export function isModelToolExecution(value: unknown): value is ModelToolExecution {
  if (typeof value !== "object" || value === null) return false;
  if (!("success" in value) || typeof value.success !== "boolean") return false;
  if (!("modelContent" in value) || typeof value.modelContent !== "string") return false;
  if (value.success) return true;
  return "error" in value && typeof value.error === "object" && value.error !== null;
}

export interface ToolEntry<Input = unknown, Output = unknown> {
  readonly id: ToolId;
  readonly metadata: ToolMetadata;
  readonly inputSchema: JSONSchema7;
  handler(input: Input, context: ToolContext): Promise<Output | ToolHandlerFailure>;
  validateInput?(input: unknown): ToolHandlerFailure | undefined;
  /**
   * handler 正常返回后判断结果是否代表业务失败；失败仍保留 `formatModelContent` 的输出。
   * 只用于「执行成功但结果失败」的工具（如命令非零退出），参数与基础设施失败走既有通道。
   */
  failureOf?(output: Output, input: Input): ToolResultFailure | undefined;
  resolveInput?(input: Input, context: ToolContext): Input | Promise<Input>;
  formatModelContent?(output: Output): string;
  /**
   * 成功时把结构化 handler output 暴露到工具事件，供 UI 展示；
   * `toModelOutput` 仍用 `formatModelContent` 生成模型文本。
   */
  exposeOutput?: boolean;
  /** Agent 进程收尾时释放该工具持有的长生命周期资源。 */
  dispose?(): void | Promise<void>;
}

/** 注册表内部擦除泛型后的工具条目；输入已由 AI SDK 按 inputSchema 校验。 */
export type AnyToolEntry = ToolEntry<unknown, unknown>;

export function defineTool<Input, Output>(
  entry: ToolEntry<Input, Output>,
): ToolEntry<Input, Output> {
  if (!MODEL_TOOL_NAME_PATTERN.test(entry.metadata.name)) {
    throw new Error(`工具名只能包含字母、数字、下划线和连字符：${entry.metadata.name}`);
  }
  return entry;
}

export function isToolHandlerFailure(value: unknown): value is ToolHandlerFailure {
  return typeof value === "object" && value !== null && "ok" in value && value.ok === false;
}
