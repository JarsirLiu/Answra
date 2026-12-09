/** 三个内置收缩阶段：工具结果清理、摘要压缩、确定性降级；默认顺序见 `defaultConvergenceStages`。 */
import type { ContextModelRequest } from "../budget";
import type { ContextCompactor } from "../compaction/compactor";
import {
  DEFAULT_TOOL_RESULT_PRUNING_POLICY,
  type ToolResultPruningPolicy,
} from "../pruning/policy";
import {
  applyPrunedToolResults,
  mergePrunedToolCallIds,
  pruneOldToolResults,
} from "../pruning/prune";
import {
  estimateContextRequestTokens,
  estimateContextRequestTokensWithAnchor,
  resolveContextTokenEstimate,
} from "../tokenEstimate";
import { trimContextRequest } from "../trim";
import type { ContextConvergenceStage, ContextStageEvidence, ContextStageResult } from "./contract";

/**
 * 旧工具结果清理。
 *
 * - `threshold`：正常请求，达到 `pruneAt` 且净节省够大才清到 `pruneTarget`；估算带 usage 锚点。
 * - `after-compaction`：只在压缩成功之后执行，强制清到 `postCompactTarget` 且取消“最近结果”保护；
 *   重建后的请求没有可用锚点，改用原始估算。
 */
export function toolResultPruneStage({
  mode,
  policy = DEFAULT_TOOL_RESULT_PRUNING_POLICY,
}: {
  mode: "threshold" | "after-compaction";
  policy?: ToolResultPruningPolicy;
}): ContextConvergenceStage {
  return {
    id: "prune",
    async run(input) {
      if (mode === "after-compaction" && !wasCompacted(input.applied)) {
        return unchangedPrune(input.request);
      }
      const estimateTokens =
        mode === "threshold"
          ? (request: ContextModelRequest) =>
              estimateContextRequestTokensWithAnchor(request, input.anchor)
          : estimateContextRequestTokens;
      if (mode === "threshold" && estimateTokens(input.request) < input.budget.pruneAt) {
        return unchangedPrune(input.request);
      }
      const result = pruneOldToolResults({
        request: input.request,
        targetTokens:
          mode === "threshold" ? input.budget.pruneTarget : input.budget.postCompactTarget,
        policy: mode === "threshold" ? policy : withoutRecentProtection(policy),
        estimateTokens,
      });
      if (mode === "threshold" && result.savedTokens < input.budget.minPruneSaving) {
        return unchangedPrune(input.request);
      }
      return {
        request: result.request,
        evidence: {
          id: "prune",
          applied: result.prunedCount > 0,
          savedTokens: result.savedTokens,
          prunedCount: result.prunedCount,
          prunedToolCallIds: result.prunedToolCallIds,
        },
        watermark: mergePrunedToolCallIds({
          existing: input.watermark,
          added: result.prunedToolCallIds,
        }),
      };
    },
  };
}

/** 摘要压缩：触发判定同时参考本地估算与本 Turn 的 provider 实报下界；成功后重建请求并套用水印。 */
export function compactionStage(compactor: ContextCompactor): ContextConvergenceStage {
  return {
    id: "compaction",
    async run(input) {
      const decisionEstimate = resolveContextTokenEstimate(input.request, input.anchor);
      // 清理过工具结果时从实报里扣掉本轮节省量，仍是当前请求的保守下界，不能整个丢弃。
      const savedByPrune = input.applied.reduce(
        (total, evidence) => (evidence.id === "prune" ? total + evidence.savedTokens : total),
        0,
      );
      const measuredFloor =
        input.measuredInputTokens === undefined
          ? undefined
          : Math.max(0, input.measuredInputTokens - savedByPrune);
      const decisionTokens =
        measuredFloor === undefined
          ? decisionEstimate.tokens
          : Math.max(decisionEstimate.tokens, measuredFloor);
      const outcome = await compactor.prepare({
        conversationId: input.conversationId,
        getAccessToken: input.getAccessToken,
        triggerTokens: input.budget.compactAt,
        retainedUserTokens: input.budget.retainedUserTokens,
        postCompactTarget: input.budget.postCompactTarget,
        summaryInputLimit: input.budget.inputLimit,
        finalRequestTokens: decisionTokens,
        estimatedTokens: decisionEstimate.tokens,
        ...(decisionEstimate.measuredTokens === undefined
          ? {}
          : { measuredTokens: decisionEstimate.measuredTokens }),
        prunedToolCallIds: input.watermark,
        summaryMaxTokens: input.budget.summaryMaxTokens,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        ...(input.command.trigger === undefined ? {} : { trigger: input.command.trigger }),
        ...(input.command.reason === undefined ? {} : { reason: input.command.reason }),
        ...(input.command.operationId === undefined
          ? {}
          : { operationId: input.command.operationId }),
        ...(input.command.force ? { force: true } : {}),
        ...(input.command.bypassFailureBreaker ? { bypassFailureBreaker: true } : {}),
        ...(input.command.instructions === undefined
          ? {}
          : { instructions: input.command.instructions }),
      });
      if (outcome.status !== "compacted") {
        return {
          request: input.request,
          evidence: { id: "compaction", applied: false, outcome },
        };
      }
      const rebuilt = await input.rebuild();
      return {
        request: applyPrunedToolResults({ request: rebuilt, toolCallIds: input.watermark }).request,
        evidence: { id: "compaction", applied: true, outcome },
      };
    },
  };
}

/** 确定性降级：压缩成功时降到 `postCompactTarget` 并保护摘要前缀，否则降到输入硬上限。 */
export function trimStage({
  clearToolResults = true,
}: {
  clearToolResults?: boolean;
} = {}): ContextConvergenceStage {
  return {
    id: "trim",
    async run(input) {
      const compaction = lastCompaction(input.applied);
      const compacted = compaction?.applied === true && compaction.outcome.status === "compacted";
      const result = trimContextRequest(input.request, input.budget, {
        ...(compacted
          ? {
              targetTokens: input.budget.postCompactTarget,
              // 投影顺序是“保留用户消息 + 摘要 + 尾段”，两者都必须留在受保护前缀里。
              preserveLeadingMessages: compaction.outcome.retainedUserMessages + 1,
            }
          : { usageAnchor: input.anchor }),
        clearToolResults,
      });
      return { request: result, evidence: { id: "trim", applied: result !== input.request } };
    },
  };
}

/** 默认管线：清理（默认关闭）→ 压缩 → 压缩后清理 → 降级；顺序是产品决定，不散落在调用方。 */
export function defaultConvergenceStages({
  compactor,
  pruningPolicy = DEFAULT_TOOL_RESULT_PRUNING_POLICY,
  pruneToolResults = false,
}: {
  compactor: ContextCompactor;
  pruningPolicy?: ToolResultPruningPolicy;
  pruneToolResults?: boolean;
}): readonly ContextConvergenceStage[] {
  const stages: ContextConvergenceStage[] = [];
  if (pruneToolResults) {
    stages.push(toolResultPruneStage({ mode: "threshold", policy: pruningPolicy }));
  }
  stages.push(compactionStage(compactor));
  if (pruneToolResults) {
    stages.push(toolResultPruneStage({ mode: "after-compaction", policy: pruningPolicy }));
  }
  stages.push(trimStage({ clearToolResults: pruneToolResults }));
  return stages;
}

function wasCompacted(evidence: readonly ContextStageEvidence[]): boolean {
  return evidence.some((item) => item.id === "compaction" && item.applied);
}

function lastCompaction(
  evidence: readonly ContextStageEvidence[],
): Extract<ContextStageEvidence, { id: "compaction" }> | undefined {
  for (let index = evidence.length - 1; index >= 0; index -= 1) {
    const item = evidence[index];
    if (item?.id === "compaction") return item;
  }
  return undefined;
}

function unchangedPrune(request: ContextModelRequest): ContextStageResult {
  return {
    request,
    evidence: {
      id: "prune",
      applied: false,
      savedTokens: 0,
      prunedCount: 0,
      prunedToolCallIds: [],
    },
  };
}

/** 压缩路径取消“最近结果”保护：保留尾段中的可清结果按目标清理，关键结果由摘要承载。 */
function withoutRecentProtection(policy: ToolResultPruningPolicy): ToolResultPruningPolicy {
  return {
    ...policy,
    protectedRecentResults: 0,
    protectedRecentMessages: 0,
  };
}
