/** MCP 工具适配层：连接目录、工具条目与命名规则。 */
export {
  createMcpToolCatalog,
  MCP_SERVER_ERROR_MAX_CHARS,
  type McpCatalogClient,
  type McpServerStatus,
  type McpServerSummary,
  type McpToolCatalog,
  type McpToolCatalogOptions,
} from "./catalog";
export { mcpServerDefinitionKey } from "./definitionKey";
export {
  createMcpToolEntry,
  MCP_TOOL_MAX_OUTPUT_BYTES,
  MCP_TOOL_MODEL_MAX_CHARS,
  MCP_TOOL_TIMEOUT_MS,
  type McpToolClient,
  type McpToolEntryOptions,
  modelText,
} from "./entry";
export {
  MCP_MODEL_TOOL_NAME_MAX_LENGTH,
  mcpModelToolName,
  mcpToolId,
  uniqueModelToolName,
} from "./toolName";
