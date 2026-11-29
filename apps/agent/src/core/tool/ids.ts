/** 内置工具的静态 ID；只放 ID，import 方不得借此获取工具实现。 */
import { toolId } from "./contracts";

export const SKILL_TOOL_ID = toolId("skill.load");
export const WEB_SEARCH_TOOL_ID = toolId("web.search");
export const WEB_FETCH_TOOL_ID = toolId("web.fetch");
/** 浏览器工具：在 agent 进程执行语义，经窄端口调用 desktop 的 CDP 原语。 */
export const BROWSER_SNAPSHOT_TOOL_ID = toolId("browser.snapshot");
export const BROWSER_NAVIGATE_TOOL_ID = toolId("browser.navigate");
export const BROWSER_CLICK_TOOL_ID = toolId("browser.click");
export const BROWSER_FILL_TOOL_ID = toolId("browser.fill");
