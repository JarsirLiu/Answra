import { describe, expect, it } from "vitest";
import { CODING_POLICY } from "../../../src/bots/coding/policy";
import { BROWSER_CHAT_PROFILE, CHAT_PROFILES } from "../../../src/bots/general/profile";
import { createBuiltinToolRegistry } from "../../../src/core/tool";

/** 系统提示词只写通用行为；工具能力归工具描述，见 architecture Note。 */
const SHELL_COMMANDS = ["rg", "grep", "bash", "powershell", "pwsh", "cmd"] as const;
const EXTRA_TOOL_NAMES = ["Skill"] as const;

function forbiddenTokens(): string[] {
  const registered = createBuiltinToolRegistry()
    .list()
    .map(({ metadata }) => metadata.name);
  return [...new Set([...registered, ...EXTRA_TOOL_NAMES, ...SHELL_COMMANDS])];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function assertToolAgnostic(prompt: string): void {
  for (const token of forbiddenTokens()) {
    // 按整词匹配：`rg` 不能误伤 large/target/argument 这类普通英文词。
    const pattern = new RegExp(`\\b${escapeRegExp(token)}\\b`);
    expect(pattern.test(prompt), `system prompt must not name "${token}"`).toBe(false);
  }
}

const PROFILES: readonly [string, string][] = [
  ["general-chat", CHAT_PROFILES["general-chat"].systemPrompt],
  ["browser-chat", BROWSER_CHAT_PROFILE.systemPrompt],
  ["coding", CODING_POLICY.systemPrompt],
];

describe("bot system prompts stay tool-agnostic", () => {
  for (const [name, prompt] of PROFILES) {
    it(`${name} does not name tools or shell commands`, () => {
      assertToolAgnostic(prompt);
    });
  }

  it("fails when a prompt names a tool", () => {
    expect(() => assertToolAgnostic("prefer rg")).toThrow();
    expect(() => assertToolAgnostic("优先使用 Grep")).toThrow();
  });

  it("ignores ordinary words that merely contain a shell command", () => {
    expect(() => assertToolAgnostic("a large target argument")).not.toThrow();
  });
});
