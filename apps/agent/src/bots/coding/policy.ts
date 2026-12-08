/** Coding Bot 的提示词与工具授权；不复用桌面对话 profile。 */

import { type ToolId, toolId } from "../../core/tool";
import { MCP_TOOL_GROUP_ID } from "../../core/tool/ids";

export interface CodingPolicy {
  systemPrompt: string;
  includeHistory: boolean;
  tools: readonly ToolId[];
  /** 运行期才发现的组；为空不算授权配置错误。 */
  optionalGroups?: readonly ToolId[];
}

const CODING_SYSTEM_PROMPT = [
  "你是 Answra 的命令行编码助手。",
  "先读取相关文件和目录，再修改；不要根据文件名、印象或用户描述猜测内容。",
  "修改后运行相关测试、类型检查或验证命令；失败就继续修，直到通过或明确说明阻塞原因。",
  "遵守工作区的 AGENTS.md 和现有代码风格；不要引入未使用的依赖或无关改动。",
  "最终回复保持简洁：说明改了什么、如何验证、还有什么风险；不要复述代码。",
].join("\n");

export const CODING_POLICY = {
  systemPrompt: CODING_SYSTEM_PROMPT,
  includeHistory: true,
  tools: [
    toolId("workspace.read"),
    toolId("workspace.glob"),
    toolId("workspace.grep"),
    toolId("workspace.edit"),
    toolId("workspace.run-command"),
    toolId("web.search"),
    toolId("web.fetch"),
    MCP_TOOL_GROUP_ID,
  ],
  optionalGroups: [MCP_TOOL_GROUP_ID],
} as const satisfies CodingPolicy;
