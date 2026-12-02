/** MCP tool 到模型工具名的稳定映射：只允许字母、数字、下划线与连字符。 */
import { type ToolId, toolId } from "../contracts";

/** provider 对工具名的上限；超出后截断，冲突由 catalog 追加序号。 */
export const MCP_MODEL_TOOL_NAME_MAX_LENGTH = 64;
const INVALID_MODEL_NAME_CHARS = /[^A-Za-z0-9_-]/g;

export function mcpToolId(serverId: string, toolName: string): ToolId {
  return toolId(`mcp:${serverId}:${toolName}`);
}

export function mcpModelToolName(serverId: string, toolName: string): string {
  return `mcp_${serverId}_${toolName}`
    .replace(INVALID_MODEL_NAME_CHARS, "_")
    .slice(0, MCP_MODEL_TOOL_NAME_MAX_LENGTH);
}

/** 同名冲突时追加 `_2`、`_3`…，仍不超过 provider 上限。 */
export function uniqueModelToolName(base: string, used: ReadonlySet<string>): string {
  if (!used.has(base)) return base;
  for (let index = 2; ; index += 1) {
    const suffix = `_${index}`;
    const candidate = `${base.slice(0, MCP_MODEL_TOOL_NAME_MAX_LENGTH - suffix.length)}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
}
