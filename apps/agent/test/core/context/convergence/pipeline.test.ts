import type { ModelMessage } from "ai";
import { describe, expect, it } from "vitest";
import { resolveContextBudget } from "../../../../src/core/context/budget";
import type {
  ContextConvergenceStage,
  ContextStageInput,
} from "../../../../src/core/context/convergence/contract";
import { ContextConvergencePipeline } from "../../../../src/core/context/convergence/pipeline";
import { toolResultPruneStage, trimStage } from "../../../../src/core/context/convergence/stages";
import { PRUNED_TOOL_RESULT_TEXT } from "../../../../src/core/context/pruning/clearedResult";
import type { ToolResultPruningPolicy } from "../../../../src/core/context/pruning/policy";
import { READ_TOOL_NAME } from "../../../../src/core/tool/names";

const BUDGET = resolveContextBudget({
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
});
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
    applied?: ContextStageInput["applied"];
    watermark?: ContextStageInput["watermark"];
  } = {},
): ContextStageInput {
  return {
    conversationId: "conversation-1",
    request,
    budget: BUDGET,
    anchor: undefined,
    command: { force: false, bypassFailureBreaker: false },
    applied: overrides.applied ?? [],
    watermark: overrides.watermark ?? [],
    getAccessToken: async () => "token",
    rebuild: async () => {
      throw new Error("不应重建");
    },
    measuredInputTokens: undefined,
  };
}

describe("context convergence pipeline", () => {
  it("runs stages in order and threads the request, evidence and watermark", async () => {
    const pipeline = new ContextConvergencePipeline([
      toolResultPruneStage({ mode: "threshold", policy: NO_PROTECTION }),
      trimStage(),
    ]);
    const messages = Array.from({ length: 6 }, (_, index) =>
      toolResult("r".repeat(400), `call-${index}`),
    );

    const result = await pipeline.run(stageInput({ system: "", messages }));

    expect(result.evidence.map((item) => item.id)).toEqual(["prune", "trim"]);
    expect(result.watermark).toHaveLength(6);
    expect(JSON.stringify(result.request.messages[0]?.content)).toContain(PRUNED_TOOL_RESULT_TEXT);
  });

  it("hands each stage the evidence produced by the stages before it", async () => {
    let seen = -1;
    const first: ContextConvergenceStage = {
      id: "prune",
      async run() {
        return {
          request: { system: "", messages: [] },
          evidence: {
            id: "prune",
            applied: true,
            savedTokens: 7,
            prunedCount: 1,
            prunedToolCallIds: ["call-1"],
          },
        };
      },
    };
    const second: ContextConvergenceStage = {
      id: "trim",
      async run(input) {
        seen = input.applied.length;
        return { request: input.request, evidence: { id: "trim", applied: false } };
      },
    };
    const pipeline = new ContextConvergencePipeline([first, second]);

    await pipeline.run(stageInput({ system: "", messages: [] }));

    expect(seen).toBe(1);
  });
});
