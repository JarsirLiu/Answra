import { describe, expect, it } from "vitest";
import { CHAT_PROVIDER_CATALOG } from "../../src/model/catalog";
import {
  hasExplicitReasoningPolicy,
  normalizeReasoningLevel,
  reasoningForProvider,
  reasoningLabel,
  reasoningOptions,
  reasoningProviderOptions,
} from "../../src/model/reasoning";

describe("reasoning levels", () => {
  it("offers only the levels each vendor documents", () => {
    expect(reasoningOptions("deepseek").map((option) => option.level)).toEqual([
      "off",
      "low",
      "high",
      "max",
    ]);
    expect(reasoningOptions("qwen").map((option) => option.level)).toEqual([
      "off",
      "low",
      "medium",
      "high",
    ]);
    expect(reasoningOptions("zhipu").map((option) => option.level)).toEqual(["low", "high", "max"]);
    expect(reasoningOptions("mimo").map((option) => option.level)).toEqual([
      "off",
      "low",
      "medium",
      "high",
    ]);
    expect(reasoningOptions("opencode").map((option) => option.level)).toEqual([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(reasoningOptions("unknown").map((option) => option.level)).toContain("medium");
  });

  it("requires an explicit policy for every catalog provider", () => {
    // 目录新增供应商而漏配档位时，会静默落到 custom 的全档位，把厂商不接受的档位发出去。
    for (const preset of CHAT_PROVIDER_CATALOG) {
      expect(hasExplicitReasoningPolicy(preset.id), preset.id).toBe(true);
    }
    expect(hasExplicitReasoningPolicy("unknown")).toBe(false);
  });

  it("never forwards an unsupported level and has no implicit default", () => {
    expect(reasoningForProvider("deepseek", "medium")).toBeUndefined();
    expect(reasoningForProvider("deepseek", "high")).toBe("high");
    // 未设置就是未设置：不替用户选 low，由厂商决定默认强度。
    expect(reasoningProviderOptions("deepseek")).toBeUndefined();
    expect(reasoningProviderOptions("deepseek", "medium")).toBeUndefined();
    expect(reasoningProviderOptions("zhipu", "medium")).toBeUndefined();
  });

  it("normalizes only canonical levels", () => {
    expect(normalizeReasoningLevel("  high ")).toBe("high");
    expect(normalizeReasoningLevel("turbo")).toBeUndefined();
    expect(normalizeReasoningLevel(3)).toBeUndefined();
  });

  it("labels canonical levels for command output", () => {
    expect(reasoningLabel("off")).toBe("关闭思考");
    expect(reasoningLabel("max")).toBe("最高");
  });

  it("maps off to each vendor's own switch", () => {
    expect(reasoningProviderOptions("deepseek", "off")).toEqual({
      thinking: { type: "disabled" },
    });
    expect(reasoningProviderOptions("qwen", "off")).toEqual({ enable_thinking: false });
    expect(reasoningProviderOptions("moonshot", "off")).toEqual({
      thinking: { type: "disabled" },
    });
    expect(reasoningProviderOptions("minimax", "off")).toEqual({
      thinking: { type: "disabled" },
    });
    expect(reasoningProviderOptions("nvidia", "off")).toEqual({
      chat_template_kwargs: { enable_thinking: false },
    });
    expect(reasoningProviderOptions("mimo", "off")).toEqual({
      thinking: { type: "disabled" },
    });
    expect(reasoningProviderOptions("opencode", "off")).toEqual({
      reasoningEffort: "none",
    });
    // 智谱不展示 off：旧配置里的 off 不转发。
    expect(reasoningForProvider("zhipu", "off")).toBeUndefined();
    expect(reasoningProviderOptions("zhipu", "off")).toBeUndefined();
    expect(reasoningProviderOptions("custom", "off")).toEqual({
      reasoningEffort: "none",
    });
  });

  it("maps effort levels to the vendor's effort field", () => {
    expect(reasoningProviderOptions("openai", "xhigh")).toEqual({
      reasoningEffort: "xhigh",
    });
    expect(reasoningProviderOptions("deepseek", "max")).toEqual({
      reasoningEffort: "max",
    });
    expect(reasoningProviderOptions("qwen", "medium")).toEqual({
      enable_thinking: true,
      thinking_budget: 16384,
    });
    expect(reasoningProviderOptions("moonshot", "low")).toEqual({
      reasoningEffort: "low",
    });
    expect(reasoningProviderOptions("nvidia", "high")).toEqual({
      reasoningEffort: "high",
    });
    expect(reasoningProviderOptions("zhipu", "max")).toEqual({ reasoningEffort: "max" });
    expect(reasoningProviderOptions("mimo", "medium")).toEqual({
      reasoningEffort: "medium",
    });
    expect(reasoningProviderOptions("opencode", "xhigh")).toEqual({
      reasoningEffort: "xhigh",
    });
  });
});
