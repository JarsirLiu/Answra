import type { LanguageModelUsage } from "ai";
import { describe, expect, it } from "vitest";
import {
  contextInputTokens,
  type ModelUsage,
  normalizeModelUsage,
  toAgentUsage,
} from "../../../src/core/model/usage";

function required(usage: ModelUsage | undefined): ModelUsage {
  if (usage === undefined) throw new Error("expected provider usage");
  return usage;
}

function sdkUsage(overrides: Partial<LanguageModelUsage> = {}): LanguageModelUsage {
  return {
    inputTokens: 1_000,
    inputTokenDetails: {
      noCacheTokens: 400,
      cacheReadTokens: 500,
      cacheWriteTokens: 100,
    },
    outputTokens: 300,
    outputTokenDetails: { textTokens: 200, reasoningTokens: 100 },
    totalTokens: 1_300,
    ...overrides,
  };
}

describe("normalizeModelUsage", () => {
  it("keeps cache and reasoning details without re-adding them to the totals", () => {
    const usage = normalizeModelUsage(sdkUsage());

    expect(usage).toEqual({
      input: { total: 1_000, noCache: 400, cacheRead: 500, cacheWrite: 100 },
      output: { total: 300, text: 200, reasoning: 100 },
      total: 1_300,
    });
    // total 已包含 cache；contextInputTokens 只取总输入，不叠加明细。
    expect(contextInputTokens(required(usage))).toBe(1_000);
  });

  it("falls back to input + output when the provider omits totalTokens", () => {
    const usage = normalizeModelUsage(
      sdkUsage({ totalTokens: undefined, inputTokenDetails: undefined }),
    );

    expect(usage?.total).toBe(1_300);
    expect(usage?.input).toEqual({ total: 1_000 });
  });

  it("omits details the provider did not report instead of writing zeros", () => {
    const usage = normalizeModelUsage(
      sdkUsage({
        inputTokenDetails: {
          noCacheTokens: undefined,
          cacheReadTokens: 500,
          cacheWriteTokens: undefined,
        },
        outputTokenDetails: { textTokens: undefined, reasoningTokens: 100 },
      }),
    );

    expect(usage?.input).toEqual({ total: 1_000, cacheRead: 500 });
    expect(usage?.output).toEqual({ total: 300, reasoning: 100 });
  });

  it("returns undefined when the provider reports no input or output", () => {
    expect(
      normalizeModelUsage(
        sdkUsage({
          inputTokens: undefined,
          outputTokens: undefined,
          totalTokens: undefined,
        }),
      ),
    ).toBeUndefined();
  });

  it("reports the context input without adding cache or output", () => {
    const usage = normalizeModelUsage({
      inputTokens: 900,
      inputTokenDetails: {
        noCacheTokens: 100,
        cacheReadTokens: 800,
        cacheWriteTokens: 0,
      },
      outputTokens: 50,
      outputTokenDetails: { textTokens: 50, reasoningTokens: 0 },
      totalTokens: 950,
    });

    expect(contextInputTokens(required(usage))).toBe(900);
  });
});

describe("toAgentUsage", () => {
  it("projects the normalized facts into the shared event payload", () => {
    const usage = normalizeModelUsage(sdkUsage());

    expect(toAgentUsage(required(usage))).toEqual({
      inputTokens: 1_000,
      outputTokens: 300,
      totalTokens: 1_300,
      inputTokenDetails: {
        noCacheTokens: 400,
        cacheReadTokens: 500,
        cacheWriteTokens: 100,
      },
      outputTokenDetails: { textTokens: 200, reasoningTokens: 100 },
    });
  });

  it("does not emit empty detail objects", () => {
    const usage = normalizeModelUsage({
      inputTokens: 10,
      inputTokenDetails: {
        noCacheTokens: undefined,
        cacheReadTokens: undefined,
        cacheWriteTokens: undefined,
      },
      outputTokens: undefined,
      outputTokenDetails: { textTokens: undefined, reasoningTokens: undefined },
      totalTokens: 10,
    });

    expect(toAgentUsage(required(usage))).toEqual({ inputTokens: 10, totalTokens: 10 });
  });
});
