import { describe, expect, it } from "vitest";
import {
  ANSWER_REASONING_DEFAULT,
  answerReasoningForProvider,
  answerReasoningOptions,
  answerReasoningProviderOptions,
  hasExplicitAnswerReasoningPolicy,
  normalizeAnswerReasoningLevel,
} from "../../src/model/answerReasoning";
import { CHAT_PROVIDER_CATALOG } from "../../src/model/catalog";

describe("answer reasoning", () => {
  it("offers only the levels each vendor documents", () => {
    expect(answerReasoningOptions("deepseek").map((option) => option.level)).toEqual([
      "off",
      "low",
      "high",
      "max",
    ]);
    expect(answerReasoningOptions("qwen").map((option) => option.level)).toEqual([
      "off",
      "low",
      "medium",
      "high",
    ]);
    expect(answerReasoningOptions("zhipu").map((option) => option.level)).toEqual([
      "low",
      "high",
      "max",
    ]);
    expect(answerReasoningOptions("mimo").map((option) => option.level)).toEqual([
      "off",
      "low",
      "medium",
      "high",
    ]);
    expect(answerReasoningOptions("opencode").map((option) => option.level)).toEqual([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(answerReasoningOptions("unknown").map((option) => option.level)).toContain("medium");
  });

  it("requires an explicit policy for every catalog provider", () => {
    // 目录新增供应商而漏配档位时，会静默落到 custom 的全档位，把厂商不接受的档位发出去。
    for (const preset of CHAT_PROVIDER_CATALOG) {
      expect(hasExplicitAnswerReasoningPolicy(preset.id), preset.id).toBe(true);
    }
    expect(hasExplicitAnswerReasoningPolicy("unknown")).toBe(false);
  });

  it("defaults to low and never forwards an unsupported level", () => {
    expect(ANSWER_REASONING_DEFAULT).toBe("low");
    expect(answerReasoningForProvider("deepseek", "medium")).toBeUndefined();
    expect(answerReasoningForProvider("deepseek", "high")).toBe("high");
  });

  it("normalizes only canonical levels", () => {
    expect(normalizeAnswerReasoningLevel("  high ")).toBe("high");
    expect(normalizeAnswerReasoningLevel("turbo")).toBeUndefined();
    expect(normalizeAnswerReasoningLevel(3)).toBeUndefined();
  });

  it("maps off to each vendor's own switch", () => {
    expect(answerReasoningProviderOptions("deepseek", "off")).toEqual({
      thinking: { type: "disabled" },
    });
    expect(answerReasoningProviderOptions("qwen", "off")).toEqual({ enable_thinking: false });
    expect(answerReasoningProviderOptions("moonshot", "off")).toEqual({
      thinking: { type: "disabled" },
    });
    expect(answerReasoningProviderOptions("minimax", "off")).toEqual({
      thinking: { type: "disabled" },
    });
    expect(answerReasoningProviderOptions("nvidia", "off")).toEqual({
      chat_template_kwargs: { enable_thinking: false },
    });
    expect(answerReasoningProviderOptions("mimo", "off")).toEqual({
      thinking: { type: "disabled" },
    });
    expect(answerReasoningProviderOptions("opencode", "off")).toEqual({
      reasoningEffort: "none",
    });
    // 智谱不展示 off：旧配置里的 off 不转发，回落到默认 low。
    expect(answerReasoningForProvider("zhipu", "off")).toBeUndefined();
    expect(answerReasoningProviderOptions("zhipu", "off")).toEqual({ reasoningEffort: "low" });
    expect(answerReasoningProviderOptions("custom", "off")).toEqual({
      reasoningEffort: "none",
    });
  });

  it("maps effort levels to the vendor's effort field", () => {
    expect(answerReasoningProviderOptions("openai", "xhigh")).toEqual({
      reasoningEffort: "xhigh",
    });
    expect(answerReasoningProviderOptions("deepseek", "max")).toEqual({
      reasoningEffort: "max",
    });
    expect(answerReasoningProviderOptions("qwen", "medium")).toEqual({
      enable_thinking: true,
      thinking_budget: 16384,
    });
    expect(answerReasoningProviderOptions("moonshot", "low")).toEqual({
      reasoningEffort: "low",
    });
    expect(answerReasoningProviderOptions("nvidia", "high")).toEqual({
      reasoningEffort: "high",
    });
    expect(answerReasoningProviderOptions("zhipu", "max")).toEqual({ reasoningEffort: "max" });
    expect(answerReasoningProviderOptions("mimo", "medium")).toEqual({
      reasoningEffort: "medium",
    });
    expect(answerReasoningProviderOptions("opencode", "xhigh")).toEqual({
      reasoningEffort: "xhigh",
    });
    // 未配置或档位不受支持时按默认 low 发送，避免答题退回厂商默认的高强度。
    expect(answerReasoningProviderOptions("deepseek")).toEqual({ reasoningEffort: "low" });
    expect(answerReasoningProviderOptions("deepseek", "medium")).toEqual({
      reasoningEffort: "low",
    });
    // 智谱不接受 medium，按默认 low 发送而不是原样透传。
    expect(answerReasoningProviderOptions("zhipu", "medium")).toEqual({
      reasoningEffort: "low",
    });
  });
});
