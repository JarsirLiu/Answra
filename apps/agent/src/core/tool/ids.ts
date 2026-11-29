/** 内置工具的静态 ID；只放 ID，import 方不得借此获取工具实现。 */
import { toolId } from "./contracts";

export const SKILL_TOOL_ID = toolId("skill.load");
export const WEB_SEARCH_TOOL_ID = toolId("web.search");
export const WEB_FETCH_TOOL_ID = toolId("web.fetch");
