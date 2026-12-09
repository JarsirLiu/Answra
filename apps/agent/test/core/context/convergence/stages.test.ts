import type { ModelMessage } from "ai";
import { describe, expect, it, vi } from "vitest";
import { resolveContextBudget } from "../../../../src/core/context/budget";
import type { ContextCompactor } from "../../../../src/core/context/compaction/compactor";
import type {
  ContextStageEvidence,
  ContextStageInput,
} from "../../../../src/core/context/convergence/contract";
import {
  compactionStage,
  defaultConvergenceStages,
  toolResultPruneStage,
  trimStage,
} from "../../../../src/core/context/convergence/stages";
import { PRUNED_TOOL_RESULT_TEXT } from "../../../../src/core/context/pruning/clearedResult";
import type { ToolResultPruningPolicy } from "../../../../src/core/context/pruning/policy";
import { READ_TOOL_NAME } from "../../../../src/core/tool/names";

const BASE_POLICY = {
  maxInputTokens: 2_950,
  outputReserveTokens: 50,
  safetyTokens: 100,
  fixedOverheadTokens: 100,
  compactAt: 1_250,
  pruneAt: 500,
  pruneTarget: 100,
  minPruneSaving: 400,
  postCompactTarget: 2_000,
  retainedUserTokens: 200,
  summaryMaxTokens: 500,
};
const BUDGET = resolveContextBudget(BASE_POLICY);
const SMALL_TARGET_BUDGET = resolveContextBudget({ ...BASE_POLICY, postCompactTarget: 100 });
const TRIM_BUDGET = resolveContextBudget({ ...BASE_POLICY, postCompactTarget: 300 });
const NO_PROTECTION: ToolResultPruningPolicy = {
  clearableToolNames: [READ_TOOL_NAME],
  protectedRecentResults: 0,
  protectedRecentMessages: 0,
};

function toolResult(value: string, toolCallId: string): ModelMessage {
  return {
    role: "tool",
    content: [
      {
        type: "tool-result",
        toolCallId,
        toolName: READ_TOOL_NAME,
        output: { type: "text", value },
      },
    ],
  };
}

function stageInput(
  request: ContextStageInput["request"],
  overrides: {
    budget?: ContextStageInput["budget"];
    applied?: ContextStageInput["applied"];
    watermark?: ContextStageInput["watermark"];
    rebuild?: ContextStageInput["rebuild"];
  } = {},
): ContextStageInput {
  return {
    conversationId: "conversation-1",
    request,
    budget: overrides.budget ?? BUDGET,
    anchor: undefined,
    command: { force: false, bypassFailureBreaker: false },
    applied: overrides.applied ?? [],
    watermark: overrides.watermark ?? [],
    getAccessToken: async () => "token",
    rebuild:
      overrides.rebuild ??
      (async () => {
        throw new Error("不应重建");
      }),
    measuredInputTokens: undefined,
  };
}

function compactionEvidence(applied: boolean): ContextStageEvidence {
  return {
    id: "compaction",
    applied,
    outcome: applied
      ? { status: "compacted", summarizedMessages: 4, retainedUserMessages: 1 }
      : { status: "skipped", reason: "below-threshold" },
  };
}

describe("tool result prune stage", () => {
  it("does nothing below the prune threshold", async () => {
    const messages = [toolResult("r".repeat(400), "call-1")];

    const result = await toolResultPruneStage({ mode: "threshold" }).run(
      stageInput({ system: "", messages }),
    );

    expect(result.request).toEqual({ system: "", messages });
    expect(result.watermark).toBeUndefined();
    expect(result.evidence).toMatchObject({ id: "prune", applied: false });
  });

  it("clears old results and advances the watermark", async () => {
    const messages = Array.from({ length: 6 }, (_, index) =>
      toolResult("r".repeat(400), `call-${index}`),
    );

    const result = await toolResultPruneStage({ mode: "threshold", policy: NO_PROTECTION }).run(
      stageInput({ system: "", messages }, { watermark: ["call-old"] }),
    );

    expect(result.evidence).toMatchObject({ id: "prune", applied: true, prunedCount: 6 });
    expect(result.watermark).toEqual([
      "call-old",
      ...Array.from({ length: 6 }, (_, index) => `call-${index}`),
    ]);
    expect(JSON.stringify(result.request.messages[0]?.content)).toContain(PRUNED_TOOL_RESULT_TEXT);
  });

  it("stays unchanged when the saving is below the minimum", async () => {
    const messages = [
      { role: "user" as const, content: "a".repeat(1_600) },
      ...Array.from({ length: 5 }, (_, index) => toolResult("r".repeat(100), `call-${index}`)),
    ];

    const result = await toolResultPruneStage({ mode: "threshold", policy: NO_PROTECTION }).run(
      stageInput({ system: "", messages }),
    );

    expect(result.request).toEqual({ system: "", messages });
    expect(result.evidence).toMatchObject({ id: "prune", applied: false });
  });

  it("does not clean after compaction when no compression happened", async () => {
    const messages = Array.from({ length: 3 }, (_, index) =>
      toolResult("r".repeat(400), `call-${index}`),
    );

    const result = await toolResultPruneStage({ mode: "after-compaction" }).run(
      stageInput({ system: "", messages }, { budget: SMALL_TARGET_BUDGET }),
    );

    expect(result.request).toEqual({ system: "", messages });
    expect(result.evidence).toMatchObject({ id: "prune", applied: false });
  });

  it("ignores recent-result protection after compaction", async () => {
    const messages = Array.from({ length: 3 }, (_, index) =>
      toolResult("r".repeat(400), `call-${index}`),
    );

    const result = await toolResultPruneStage({
      mode: "after-compaction",
      policy: {
        clearableToolNames: [READ_TOOL_NAME],
        protectedRecentResults: 10,
        protectedRecentMessages: 10,
      },
    }).run(
      stageInput(
        { system: "", messages },
        { budget: SMALL_TARGET_BUDGET, applied: [compactionEvidence(true)] },
      ),
    );

    expect(result.evidence).toMatchObject({ id: "prune", applied: true, prunedCount: 3 });
  });
});

describe("compaction stage", () => {
  it("leaves the request untouched when compaction is skipped", async () => {
    const compactor = {
      prepare: async () => ({ status: "skipped", reason: "below-threshold" }),
    } as unknown as ContextCompactor;
    const request = { system: "", messages: [toolResult("原始内容", "call-1")] };

    const result = await compactionStage(compactor).run(stageInput(request));

    expect(result.request).toBe(request);
    expect(result.evidence).toMatchObject({ id: "compaction", applied: false });
  });

  it("rebuilds the request and re-applies the watermark after compacting", async () => {
    const compactor = {
      prepare: async () => ({
        status: "compacted",
        summarizedMessages: 3,
        retainedUserMessages: 1,
      }),
    } as unknown as ContextCompactor;
    const rebuild = vi.fn(async () => ({
      system: "summary",
      messages: [toolResult("原始内容", "call-1")],
    }));

    const result = await compactionStage(compactor).run(
      stageInput(
        { system: "", messages: [toolResult("原始内容", "call-1")] },
        { watermark: ["call-1"], rebuild },
      ),
    );

    expect(rebuild).toHaveBeenCalledOnce();
    expect(result.evidence).toMatchObject({ id: "compaction", applied: true });
    expect(JSON.stringify(result.request.messages[0]?.content)).toContain(PRUNED_TOOL_RESULT_TEXT);
  });
});

describe("trim stage", () => {
  it("keeps the request when it already fits the input limit", async () => {
    const request = {
      system: "",
      messages: [
        { role: "user" as const, content: "摘要占位" },
        { role: "user" as const, content: "a".repeat(4_000) },
      ],
    };

    const result = await trimStage().run(
      stageInput(request, { budget: TRIM_BUDGET, applied: [compactionEvidence(false)] }),
    );

    expect(result.request).toBe(request);
    expect(result.evidence).toEqual({ id: "trim", applied: false });
  });

  it("trims to the post-compaction target after compaction", async () => {
    const request = {
      system: "",
      messages: [
        { role: "user" as const, content: "摘要占位" },
        { role: "user" as const, content: "a".repeat(4_000) },
      ],
    };

    const result = await trimStage().run(
      stageInput(request, { budget: TRIM_BUDGET, applied: [compactionEvidence(true)] }),
    );

    expect(result.evidence).toEqual({ id: "trim", applied: true });
    expect(result.request.messages[0]).toEqual({ role: "user", content: "摘要占位" });
  });

  it("leaves tool results to the truncation fallback when clearing is disabled", async () => {
    const messages = Array.from({ length: 7 }, (_, index) =>
      toolResult("r".repeat(1_600), `call-${index}`),
    );

    const result = await trimStage({ clearToolResults: false }).run(
      stageInput({ system: "", messages }),
    );

    const serialized = JSON.stringify(result.request.messages);
    expect(serialized).not.toContain(PRUNED_TOOL_RESULT_TEXT);
    expect(serialized).toContain("[内容因上下文上限被截断]");
  });
});

describe("default convergence stages", () => {
  const compactor = { prepare: vi.fn() } as unknown as ContextCompactor;

  it("orders cleaning around compression and always ends with trimming", () => {
    expect(
      defaultConvergenceStages({ compactor, pruneToolResults: true }).map((stage) => stage.id),
    ).toEqual(["prune", "compaction", "prune", "trim"]);
  });

  it("drops both cleaning stages when cleaning is disabled", () => {
    expect(
      defaultConvergenceStages({ compactor, pruneToolResults: false }).map((stage) => stage.id),
    ).toEqual(["compaction", "trim"]);
  });
});
