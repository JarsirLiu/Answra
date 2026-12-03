import { describe, expect, it } from "vitest";
import {
  ANSWER_REASONING_DEFAULT,
  answerReasoningForProvider,
  answerReasoningOptions,
  answerReasoningProviderOptions,
  normalizeAnswerReasoningLevel,
} from "../../src/model/answerReasoning";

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
    expect(answerReasoningOptions("unknown").map((option) => option.level)).toContain("medium");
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
    // 未配置或档位不受支持时按默认 low 发送，避免答题退回厂商默认的高强度。
    expect(answerReasoningProviderOptions("deepseek")).toEqual({ reasoningEffort: "low" });
    expect(answerReasoningProviderOptions("deepseek", "medium")).toEqual({
      reasoningEffort: "low",
    });
  });
});
