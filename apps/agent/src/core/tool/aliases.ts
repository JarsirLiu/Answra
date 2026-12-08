/** 模型工具名修复：把常见别名改到当前已授权工具，避免 UnknownTool 终止整轮对话。 */

import type { ToolCallRepairFunction, ToolSet } from "ai";

/**
 * Claude Code 常用工具名与本地 wire name 的映射。
 * 只修名字，不改参数；目标工具不在本次 `ToolSet` 里时不修复。
 */
const NAME_ALIASES: Readonly<Record<string, string>> = {
  bash: "runcommand",
  run_command: "runcommand",
  "run-command": "runcommand",
  shell: "runcommand",
  update: "edit",
  "workspace.edit": "edit",
  "workspace.read": "read",
  "workspace.grep": "grep",
  "workspace.glob": "glob",
  skill_load: "skill",
  "skill.load": "skill",
  web_search: "websearch",
  "web.search": "websearch",
  web_fetch: "webfetch",
  "web.fetch": "webfetch",
};

export function createToolCallRepair(tools: ToolSet | undefined): ToolCallRepairFunction<ToolSet> {
  return async ({ toolCall }) => {
    if (tools === undefined) return null;
    const byLowerName = new Map<string, string>();
    for (const name of Object.keys(tools)) byLowerName.set(name.toLowerCase(), name);

    const requested = toolCall.toolName.trim().toLowerCase();
    const direct = byLowerName.get(requested);
    if (direct !== undefined) return { ...toolCall, toolName: direct };

    const alias = NAME_ALIASES[requested];
    const target = alias === undefined ? undefined : byLowerName.get(alias);
    if (target === undefined) return null;
    return { ...toolCall, toolName: target };
  };
}
