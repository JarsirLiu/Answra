import { describe, expect, it } from "vitest";
import {
  BROWSER_CHAT_PROFILE,
  CHAT_PROFILES,
  composeGeneralChatProfile,
} from "../../src/bots/general/profile";
import { createConversationBots } from "../../src/conversation/bots";
import { AgentRuntime } from "../../src/core/agent/runtime";
import { createBuiltinToolRegistry } from "../../src/core/tool/builtin";
import {
  BROWSER_JS_TOOL_ID,
  COMPUTER_ACT_TOOL_ID,
  COMPUTER_APP_TOOL_ID,
  COMPUTER_GUIDE_TOOL_ID,
  COMPUTER_OBSERVE_TOOL_ID,
  WEB_FETCH_TOOL_ID,
  WEB_SEARCH_TOOL_ID,
} from "../../src/core/tool/ids";
import { MemoryConversationStore } from "../../src/core/transcript/memoryStore";
import { storeBackedTranscript } from "../support/storeBackedTranscript";

function createBots(profile?: typeof BROWSER_CHAT_PROFILE) {
  const agentRuntime = new AgentRuntime({});
  const store = new MemoryConversationStore();
  const bots = createConversationBots({
    agentRuntime,
    store,
    transcript: storeBackedTranscript(store),
    tools: createBuiltinToolRegistry(),
    ...(profile === undefined ? {} : { profile }),
  });
  return { agentRuntime, bots };
}

describe("createConversationBots", () => {
  it("applies the profile the host injects", () => {
    const { agentRuntime, bots } = createBots(BROWSER_CHAT_PROFILE);

    // 宿主注入浏览器工具时 profile 必须真的到达 Bot；被中间层丢弃会让 browser.js 永远不被授权。
    expect(bots[0]?.policy).toBe(BROWSER_CHAT_PROFILE);
    expect(bots[0]?.policy.tools).toContain(BROWSER_JS_TOOL_ID);

    agentRuntime.dispose();
  });

  it("gives the base chat profile web search and keeps BrowserUse on top", () => {
    const { agentRuntime, bots } = createBots();
    const baseTools = bots[0]?.policy.tools ?? [];

    // 搜索公开信息是一等能力，不能只存在于桌面浏览器 profile。
    expect(baseTools).toContain(WEB_SEARCH_TOOL_ID);
    expect(baseTools).toContain(WEB_FETCH_TOOL_ID);
    expect(BROWSER_CHAT_PROFILE.tools).toContain(WEB_SEARCH_TOOL_ID);
    expect(BROWSER_CHAT_PROFILE.tools).toContain(BROWSER_JS_TOOL_ID);

    agentRuntime.dispose();
  });

  it("falls back to the general chat profile when the host injects none", () => {
    const { agentRuntime, bots } = createBots();

    expect(bots[0]?.policy).toBe(CHAT_PROFILES["general-chat"]);
    expect(bots[0]?.policy.tools).not.toContain(BROWSER_JS_TOOL_ID);

    agentRuntime.dispose();
  });

  it("composes optional browser and computer capabilities without duplicating base tools or prompt", () => {
    const base = CHAT_PROFILES["general-chat"];
    expect(composeGeneralChatProfile()).toBe(base);

    const computerOnly = composeGeneralChatProfile({ computer: true });
    expect(computerOnly.systemPrompt).toBe(base.systemPrompt);
    expect(computerOnly.tools).not.toContain(BROWSER_JS_TOOL_ID);
    expect(computerOnly.tools).toContain(COMPUTER_OBSERVE_TOOL_ID);
    expect(computerOnly.tools).toContain(COMPUTER_ACT_TOOL_ID);
    expect(computerOnly.tools).toContain(COMPUTER_APP_TOOL_ID);
    expect(computerOnly.tools).toContain(COMPUTER_GUIDE_TOOL_ID);

    const both = composeGeneralChatProfile({ browser: true, computer: true });
    expect(both.tools).toContain(BROWSER_JS_TOOL_ID);
    expect(both.tools).toContain(COMPUTER_OBSERVE_TOOL_ID);
    expect(new Set(both.tools).size).toBe(both.tools.length);
    expect(base.tools).not.toContain(COMPUTER_ACT_TOOL_ID);
  });
});
