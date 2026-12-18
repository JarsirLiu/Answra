/** 内置工具的静态 ID；只放 ID，import 方不得借此获取工具实现。 */
import { toolId } from "./contracts";

export const SKILL_TOOL_ID = toolId("skill.load");
export const WEB_SEARCH_TOOL_ID = toolId("web.search");
export const WEB_FETCH_TOOL_ID = toolId("web.fetch");
/** 浏览器工具：唯一一个 JS 工具，在 agent 进程执行语义，经窄端口调用 desktop 的 CDP 原语。 */
export const BROWSER_JS_TOOL_ID = toolId("browser.js");
/** 桌面操控工具组：Agent 侧只定义动作语义，经窄端口调用 desktop 执行 OS 原语。 */
export const COMPUTER_OBSERVE_TOOL_ID = toolId("computer.observe");
export const COMPUTER_ACT_TOOL_ID = toolId("computer.act");
export const COMPUTER_APP_TOOL_ID = toolId("computer.app");
export const COMPUTER_GUIDE_TOOL_ID = toolId("computer.guide");
/**
 * MCP 工具组：profile/policy 只声明这一项，`ToolRegistry.authorize` 展开为
 * 当前已注册的 `mcp:<serverId>:<toolName>` 条目；没有 MCP 工具时展开为空。
 */
export const MCP_TOOL_GROUP_ID = toolId("mcp:*");
