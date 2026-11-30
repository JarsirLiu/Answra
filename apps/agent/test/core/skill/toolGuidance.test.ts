/** 工具的场景与用法写在工具描述里，不写进 system prompt。 */
import { describe, expect, it } from "vitest";
import { CODING_POLICY as DESKTOP_CODING_POLICY } from "../../../src/bots/coding/policy";
import { BROWSER_CHAT_PROFILE, CHAT_PROFILES } from "../../../src/bots/general/profile";
import { CODING_POLICY as CLI_CODING_POLICY } from "../../../src/coding/policy";
import { createBuiltinToolRegistry, type ToolId, toolId } from "../../../src/core/tool";

const TOOL_NAME_TOKENS = [
  "Read",
  "Grep",
  "Edit",
  "RunCommand",
  "WebSearch",
  "WebFetch",
  "BrowserJS",
  "browser.",
  "bsk",
];

const SYSTEM_PROMPTS = [
  CLI_CODING_POLICY.systemPrompt,
  DESKTOP_CODING_POLICY.systemPrompt,
  CHAT_PROFILES["general-chat"].systemPrompt,
  BROWSER_CHAT_PROFILE.systemPrompt,
];

describe("prompt guidance placement", () => {
  it("keeps tool names and usage out of every system prompt", () => {
    for (const prompt of SYSTEM_PROMPTS) {
      for (const token of TOOL_NAME_TOKENS) {
        expect(prompt).not.toContain(token);
      }
    }
  });

  it("declares when and how in the tool descriptions instead", () => {
    const registry = createBuiltinToolRegistry({
      skills: {
        list: () => [],
        find: () => undefined,
        roots: () => ({ builtin: null, user: null, workspaceRoot: null }),
      },
    });
    const description = (id: ToolId): string => registry.require(id).metadata.description;

    expect(description(toolId("workspace.run-command"))).toContain("run tests, type checks");
    expect(description(toolId("workspace.run-command"))).toContain(
      "use Edit for text-file changes",
    );
    expect(description(toolId("skill.load"))).toContain("environment setup steps");
    expect(description(toolId("web.search"))).toContain("browser-skill");
    expect(description(toolId("web.fetch"))).toContain("browser-skill");

    void registry.dispose();
  });
});
