import { describe, expect, it } from "vitest";
import {
  CHAT_PROVIDER_CATALOG,
  CUSTOM_CHAT_PROVIDER_ID,
  chatProviderAccountId,
  findChatProviderPreset,
  inferChatProviderId,
  normalizeChatProviderId,
  normalizeModelEndpoint,
} from "../../src/model";

describe("chat provider catalog", () => {
  it("has a unique id and verified https endpoints for every entry", () => {
    const ids = CHAT_PROVIDER_CATALOG.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const preset of CHAT_PROVIDER_CATALOG) {
      expect(preset.label).not.toBe("");
      // 模型名迭代快，目录里不写死模型 ID，由用户自己填。
      expect(preset).not.toHaveProperty("model");
      expect(preset.baseUrl).toMatch(/^https:\/\//);
      expect(preset.apiKeyUrl).toMatch(/^https:\/\//);
    }
  });

  it("covers the first batch of providers", () => {
    expect(CHAT_PROVIDER_CATALOG.map((preset) => preset.id)).toEqual([
      "nvidia",
      "openai",
      "deepseek",
      "qwen",
      "zhipu",
      "moonshot",
      "minimax",
      "mimo",
      "opencode",
    ]);
  });

  it("looks presets up by catalog id without guessing", () => {
    expect(findChatProviderPreset("deepseek")?.baseUrl).toBe("https://api.deepseek.com/v1");
    expect(findChatProviderPreset("unknown")).toBeUndefined();
  });

  it("points the OpenCode entry at the Go subscription endpoint", () => {
    expect(findChatProviderPreset("opencode")?.baseUrl).toBe(
      "https://opencode.ai/inference/go/openai/v1",
    );
  });

  it("folds anything outside the catalog into the custom account", () => {
    expect(normalizeChatProviderId("qwen")).toBe("qwen");
    expect(normalizeChatProviderId("unknown")).toBe(CUSTOM_CHAT_PROVIDER_ID);
    expect(normalizeChatProviderId(undefined)).toBe(CUSTOM_CHAT_PROVIDER_ID);
    expect(chatProviderAccountId("")).toBe(CUSTOM_CHAT_PROVIDER_ID);
    expect(chatProviderAccountId("minimax")).toBe("minimax");
  });

  it("normalizes endpoints to the identity form used by every model config", () => {
    expect(normalizeModelEndpoint(" https://api.deepseek.com/v1/// ")).toBe(
      "https://api.deepseek.com/v1",
    );
    expect(normalizeModelEndpoint("  ")).toBe("");
  });

  it("infers the catalog provider from an exact endpoint match only", () => {
    expect(inferChatProviderId("https://api.deepseek.com/v1")).toBe("deepseek");
    // 尾斜杠是同一端点；路径再深一层就是另一个地址，不能猜。
    expect(inferChatProviderId("https://api.deepseek.com/v1/")).toBe("deepseek");
    expect(inferChatProviderId("https://dashscope.aliyuncs.com/compatible-mode/v1")).toBe("qwen");
    expect(inferChatProviderId("http://127.0.0.1:1234/v1")).toBe(CUSTOM_CHAT_PROVIDER_ID);
    expect(inferChatProviderId("https://api.deepseek.com/v1/chat")).toBe(CUSTOM_CHAT_PROVIDER_ID);
    expect(inferChatProviderId("")).toBe(CUSTOM_CHAT_PROVIDER_ID);
  });
});
