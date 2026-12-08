import { describe, expect, it } from "vitest";
import {
  contextBudgetPolicyForModel,
  DEFAULT_CONTEXT_BUDGET_POLICY,
  resolveContextBudget,
} from "../../../src/core/context/budget";

describe("context budget", () => {
  it("resolves a 256k model to a 216k input limit and a 90% compaction trigger", () => {
    expect(resolveContextBudget()).toMatchObject({
      modelCapacityTokens: 256_000,
      maxInputTokens: 236_000,
      outputReserveTokens: 20_000,
      safetyTokens: 12_000,
      fixedOverheadTokens: 8_000,
      inputLimit: 216_000,
      compactAt: 194_400,
      pruneAt: 172_000,
      pruneTarget: 40_000,
      minPruneSaving: 132_000,
      postCompactTarget: 24_001,
      retainedUserTokens: 20_000,
      summaryMaxTokens: 4_000,
    });
  });

  it("keeps the compaction trigger below the input limit for any model capacity", () => {
    const budget = resolveContextBudget(contextBudgetPolicyForModel(128_000));
    expect(budget).toMatchObject({
      modelCapacityTokens: 128_000,
      maxInputTokens: 118_000,
      outputReserveTokens: 10_000,
      safetyTokens: 6_000,
      fixedOverheadTokens: 4_000,
      inputLimit: 108_000,
      compactAt: 97_200,
      pruneAt: 86_000,
      pruneTarget: 20_000,
      minPruneSaving: 66_000,
      postCompactTarget: 12_801,
      retainedUserTokens: 10_800,
      summaryMaxTokens: 2_000,
    });
    expect(budget.compactAt).toBeLessThan(budget.inputLimit);
  });

  it("keeps retained and summary budgets inside the input limit at small capacities", () => {
    for (const capacity of [8_000, 32_000, 128_000, 256_000]) {
      const budget = resolveContextBudget(contextBudgetPolicyForModel(capacity));
      expect(budget.pruneAt).toBeLessThan(budget.compactAt);
      expect(budget.compactAt).toBeLessThan(budget.inputLimit);
      expect(budget.retainedUserTokens + budget.summaryMaxTokens).toBeLessThan(budget.inputLimit);
    }
  });

  it("rejects a compaction trigger that is not below the input limit", () => {
    expect(() =>
      resolveContextBudget({
        ...DEFAULT_CONTEXT_BUDGET_POLICY,
        compactAt: 216_000,
      }),
    ).toThrow("摘要压缩触发点必须低于输入上限");
  });

  it("rejects a tool cleanup trigger that is not below the compaction trigger", () => {
    expect(() =>
      resolveContextBudget({
        ...DEFAULT_CONTEXT_BUDGET_POLICY,
        pruneAt: 194_400,
      }),
    ).toThrow("工具结果清理触发点必须低于摘要压缩触发点");
  });

  it("rejects retained and summary budgets that leave no input space", () => {
    expect(() =>
      resolveContextBudget({
        ...DEFAULT_CONTEXT_BUDGET_POLICY,
        retainedUserTokens: 214_000,
      }),
    ).toThrow("保留用户消息与摘要预算之和必须低于输入上限");
  });

  it("rejects invalid allocation instead of silently truncating", () => {
    expect(() =>
      resolveContextBudget({
        ...DEFAULT_CONTEXT_BUDGET_POLICY,
        maxInputTokens: 15_000,
      }),
    ).toThrow("输入预算不足以容纳安全余量与固定开销");
  });
});
