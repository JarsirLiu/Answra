/** 跨领域工具系统的公开入口：契约、静态注册表、执行器与内置工具装配。 */

export { createBuiltinToolRegistry } from "./builtin";
export {
  describeShellSyntax,
  resolveShellRuntime,
  type ShellKind,
  type ShellRuntime,
  type ShellRuntimeOptions,
  type ShellSyntax,
} from "./builtin/runCommand/shell/runtime";
export { createSkillTool } from "./builtin/skill/tool";
export { createWebTools } from "./builtin/web/tool";
export {
  type AnyToolEntry,
  defineTool,
  isModelToolExecution,
  isToolHandlerFailure,
  MODEL_TOOL_NAME_PATTERN,
  type ModelToolExecution,
  type ToolContext,
  type ToolEntry,
  type ToolFailure,
  type ToolFailureCode,
  type ToolHandlerFailure,
  type ToolId,
  type ToolMetadata,
  type ToolResult,
  type ToolResultBudget,
  type ToolResultFailure,
  type ToolSideEffectScope,
  type ToolSuccess,
  type ToolWorkerPaths,
  toolId,
} from "./contracts";
export { executeToolCall } from "./executor/executeToolCall";
export { ToolExecutionError } from "./executor/result";
export {
  createMcpToolCatalog,
  MCP_SERVER_ERROR_MAX_CHARS,
  type McpCatalogClient,
  type McpServerStatus,
  type McpServerSummary,
  type McpToolCatalog,
  type McpToolCatalogOptions,
  mcpServerDefinitionKey,
} from "./mcp";
export { type ToolAuthorization, ToolRegistry, type ToolSessionContext } from "./registry";
