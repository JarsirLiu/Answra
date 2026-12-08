/** 最终模型请求的上下文准备编排：usage 锚点、旧工具结果清理、摘要压缩、重建与硬兜底裁剪。 */
import {
  type CompactionReason,
  type ContextCompactionTrigger,
  type ContextPruningStatus,
  type ContextUsage,
  MANUAL_COMPACTION_INSTRUCTIONS_MAX_CHARS,
  type ManualCompactionResult,
} from "@answra/shared";
import type { TurnOutcome } from "@answra/shared/schema";
import {
  type ContextBudgetPolicy,
  ContextLimitExceededError,
  type ContextModelRequest,
  contextBudgetPolicyForModel,
  type ResolvedContextBudget,
  resolveContextBudget,
} from "./budget";
import type { ContextCompactor } from "./compaction/compactor";
import {
  assertToolResultPruningPolicy,
  DEFAULT_TOOL_RESULT_PRUNING_POLICY,
  type ToolResultPruningPolicy,
} from "./pruning/policy";
import {
  applyPrunedToolResults,
  mergePrunedToolCallIds,
  pruneOldToolResults,
} from "./pruning/prune";
import {
  estimateContextRequestTokens,
  estimateContextRequestTokensWithAnchor,
  resolveContextTokenEstimate,
} from "./tokenEstimate";
import { trimContextRequest } from "./trim";
import type { ContextStateStore } from "./usageAnchor";
import { ContextStateCoordinator } from "./usageState";

export interface ContextPreparationOptions {
  compactor: ContextCompactor;
  contextStateStore: ContextStateStore;
  budget?: ContextBudgetPolicy;
  /** 模型端点的总容量；优先级低于显式 budget，高于内置基准预算。 */
  modelCapacityTokens?: () => number | undefined;
  toolResultPruning?: ToolResultPruningPolicy;
  now?: () => Date;
}

export interface ContextPreparationRequest {
  conversationId: string;
  getAccessToken: () => Promise<string>;
  modelRequest: ContextModelRequest;
  rebuild: () => Promise<ContextModelRequest>;
  signal?: AbortSignal;
  trigger?: ContextCompactionTrigger;
  /** 压缩来源；缺省由压缩器按 trigger 推导，provider 超限恢复显式传 provider-overflow。 */
  reason?: CompactionReason;
  /** 手动压缩沿用 Scheduler 的操作 id；自动压缩由压缩器生成。 */
  operationId?: string;
  /** provider 已报上下文超限时强制压缩，跳过普通触发阈值。 */
  forceCompact?: boolean;
  /** 手动操作可越过失败熔断；自动与 provider 超限恢复不得越过。 */
  bypassFailureBreaker?: boolean;
  /** 手动 `/compact` 的一次性摘要偏好；自动与恢复路径不传。 */
  compactionInstructions?: string;
  /** 状态已写入 store 后通知宿主推送 snapshot；失败不影响本轮模型请求。 */
  onStatus?: () => void | Promise<void>;
}

export type ManualCompactionRequest = Omit<
  ContextPreparationRequest,
  "forceCompact" | "trigger" | "bypassFailureBreaker" | "reason"
>;

interface PreparedContext {
  request: ContextModelRequest;
  compaction: Awaited<ReturnType<ContextCompactor["prepare"]>>;
  usage: ContextUsage;
}

/** 唯一编排入口：压缩只看最终请求，压缩后重建并再次清理，仍超限时确定性裁剪。 */
export class ContextPreparation {
  private readonly compactor: ContextCompactor;
  private readonly fixedBudget?: ResolvedContextBudget;
  private readonly modelCapacityTokens?: () => number | undefined;
  private readonly toolResultPruning: ToolResultPruningPolicy;
  private readonly contextState: ContextStateCoordinator;
  private readonly store: ContextStateStore;
  private readonly now: () => Date;

  constructor({
    compactor,
    contextStateStore,
    budget,
    modelCapacityTokens,
    toolResultPruning = DEFAULT_TOOL_RESULT_PRUNING_POLICY,
    now = () => new Date(),
  }: ContextPreparationOptions) {
    assertToolResultPruningPolicy(toolResultPruning);
    this.compactor = compactor;
    this.fixedBudget = budget === undefined ? undefined : resolveContextBudget(budget);
    this.modelCapacityTokens = modelCapacityTokens;
    this.toolResultPruning = toolResultPruning;
    this.store = contextStateStore;
    this.now = now;
    this.contextState = new ContextStateCoordinator({
      store: contextStateStore,
      now,
    });
  }

  async prepareRequest(input: ContextPreparationRequest): Promise<ContextModelRequest> {
    return (await this.prepare(input)).request;
  }

  /** 发送前的最后断言：请求已由 prepare 处理过，这里只验证未被后续步骤改变。 */
  assertWithinLimit(request: ContextModelRequest): void {
    const budget = this.resolveBudget();
    const estimatedTokens = estimateContextRequestTokens(request);
    if (estimatedTokens >= budget.inputLimit) {
      throw new ContextLimitExceededError({
        estimatedTokens,
        inputLimit: budget.inputLimit,
      });
    }
  }

  /** 手动压缩：强制触发、绕过失败熔断，并在压缩后刷新 usage。 */
  async compactNow(input: ManualCompactionRequest): Promise<ManualCompactionResult> {
    const instructions = normalizeCompactionInstructions(input.compactionInstructions);
    const prepared = await this.prepare({
      ...input,
      ...(instructions === undefined ? {} : { compactionInstructions: instructions }),
      forceCompact: true,
      trigger: "manual",
      reason: "manual",
      bypassFailureBreaker: true,
    });
    return manualCompactionResult(prepared.compaction, prepared.usage);
  }

  private async prepare({
    conversationId,
    getAccessToken,
    modelRequest,
    rebuild,
    signal,
    trigger,
    reason,
    operationId,
    forceCompact = false,
    bypassFailureBreaker = false,
    compactionInstructions,
    onStatus,
  }: ContextPreparationRequest): Promise<PreparedContext> {
    const budget = this.resolveBudget();
    const state = await this.store.loadContextState(conversationId);
    const anchor = state?.usageAnchor;
    let prunedToolCallIds = state?.prunedToolCallIds ?? [];
    const applied = applyPrunedToolResults({
      request: modelRequest,
      toolCallIds: prunedToolCallIds,
    });
    const estimateTokens = (request: ContextModelRequest) =>
      estimateContextRequestTokensWithAnchor(request, anchor);
    const initialEstimate = resolveContextTokenEstimate(applied.request, anchor);
    const initial = this.pruneIfWorthwhile(
      applied.request,
      initialEstimate.tokens,
      estimateTokens,
      budget,
    );
    if (initial.prunedCount > 0) {
      prunedToolCallIds = mergePrunedToolCallIds({
        existing: prunedToolCallIds,
        added: initial.prunedToolCallIds,
      });
    }

    const decisionEstimate = resolveContextTokenEstimate(initial.request, anchor);
    // 判定只读 usage 锚点：每步结束立即提交，本 Turn 的下一步就能读到上一步实报。
    // 清理过工具结果时从实报里扣掉本轮节省量，仍是当前请求的保守下界，不能整个丢弃。
    const stepMeasured = this.contextState.latestMeasuredInputTokens(conversationId);
    const measuredFloor =
      stepMeasured === undefined ? undefined : Math.max(0, stepMeasured - initial.savedTokens);
    const decisionTokens =
      measuredFloor === undefined
        ? decisionEstimate.tokens
        : Math.max(decisionEstimate.tokens, measuredFloor);
    // 展示的「实报」只能是覆盖当前请求前缀的锚点；`measuredFloor` 只是触发判定的下界，
    // 把它当成本次请求的实测值展示，会让「估算 / 实报」看起来相差数倍。
    const measuredTokens = decisionEstimate.measuredTokens;
    const compaction = await this.compactor.prepare({
      conversationId,
      getAccessToken,
      triggerTokens: budget.compactAt,
      retainedUserTokens: budget.retainedUserTokens,
      summaryInputLimit: budget.inputLimit,
      finalRequestTokens: decisionTokens,
      estimatedTokens: decisionEstimate.tokens,
      ...(measuredTokens === undefined ? {} : { measuredTokens }),
      prunedToolCallIds,
      summaryMaxTokens: budget.summaryMaxTokens,
      ...(signal === undefined ? {} : { signal }),
      ...(trigger === undefined ? {} : { trigger }),
      ...(reason === undefined ? {} : { reason }),
      ...(operationId === undefined ? {} : { operationId }),
      ...(forceCompact ? { force: true } : {}),
      ...(bypassFailureBreaker ? { bypassFailureBreaker: true } : {}),
      ...(compactionInstructions === undefined ? {} : { instructions: compactionInstructions }),
    });

    let final: ContextModelRequest;
    let finalPruning =
      compaction.status === "compacted"
        ? { prunedCount: 0, savedTokens: 0 }
        : { prunedCount: initial.prunedCount, savedTokens: initial.savedTokens };
    if (compaction.status === "compacted") {
      const rebuilt = await rebuild();
      const rebuiltApplied = applyPrunedToolResults({
        request: rebuilt,
        toolCallIds: prunedToolCallIds,
      });
      const rebuiltTokens = estimateContextRequestTokens(rebuiltApplied.request);
      const rebuiltPruned = this.pruneIfWorthwhile(
        rebuiltApplied.request,
        rebuiltTokens,
        estimateContextRequestTokens,
        budget,
        {
          force: true,
          targetTokens: budget.postCompactTarget,
          policy: compactionToolResultPruning(this.toolResultPruning),
        },
      );
      if (rebuiltPruned.prunedCount > 0) {
        prunedToolCallIds = mergePrunedToolCallIds({
          existing: prunedToolCallIds,
          added: rebuiltPruned.prunedToolCallIds,
        });
      }
      final = trimContextRequest(rebuiltPruned.request, budget, {
        targetTokens: budget.postCompactTarget,
        // 投影顺序是“保留用户消息 + 摘要 + 尾段”，两者都必须留在受保护前缀里。
        preserveLeadingMessages: compaction.retainedUserMessages + 1,
      });
      finalPruning = {
        prunedCount: rebuiltPruned.prunedCount,
        savedTokens: rebuiltPruned.savedTokens,
      };
    } else {
      final = trimContextRequest(initial.request, budget, { usageAnchor: anchor });
    }

    const rawFinalTokens = estimateContextRequestTokens(final);
    const estimatedUsage: ContextUsage = {
      contextWindow: budget.modelCapacityTokens,
      usedTokens: rawFinalTokens,
      source: "estimate",
      updatedAt: this.now().toISOString(),
    };
    const pruning: ContextPruningStatus | undefined =
      finalPruning.prunedCount > 0
        ? {
            trigger: trigger ?? "auto",
            prunedCount: finalPruning.prunedCount,
            savedTokens: finalPruning.savedTokens,
            updatedAt: estimatedUsage.updatedAt,
          }
        : undefined;
    const previousUsage = state?.usage;
    const usage: ContextUsage =
      compaction.status === "compacted"
        ? { ...estimatedUsage, source: "compaction" }
        : previousUsage
          ? {
              ...estimatedUsage,
              usedTokens: previousUsage.usedTokens,
              source: previousUsage.source,
              updatedAt: previousUsage.updatedAt,
            }
          : estimatedUsage;
    await this.contextState.savePreparedStatus(conversationId, usage, pruning, prunedToolCallIds);

    this.contextState.stage(conversationId, {
      estimatedTokens: rawFinalTokens,
      coveredMessages: final.messages.length,
    });
    if (onStatus) {
      try {
        await onStatus();
      } catch (error) {
        console.warn("[context-preparation] status publish failed", {
          conversationId,
          error: errorText(error),
        });
      }
    }
    return { request: final, compaction, usage };
  }

  /**
   * provider 超限后的唯一兜底入口：强制压缩并越过失败熔断。
   * 只有“重跑可能取得进展”（完成压缩，或请求确实变小）才返回可重试请求。
   */
  async recoverRequest(
    request: Omit<ContextPreparationRequest, "forceCompact">,
  ): Promise<ContextModelRequest | undefined> {
    const before = estimateContextRequestTokens(request.modelRequest);
    const prepared = await this.prepare({
      ...request,
      forceCompact: true,
      reason: "provider-overflow",
      bypassFailureBreaker: true,
    });
    const after = estimateContextRequestTokens(prepared.request);
    return prepared.compaction.status === "compacted" || after < before
      ? prepared.request
      : undefined;
  }

  /** 每次 provider 响应后立即刷新展示用量；只接收已归一化的上下文输入量，不改变 Turn 校准锚点。 */
  async recordRequestUsage(conversationId: string, contextInputTokens: number): Promise<void> {
    await this.contextState.recordRequestUsage(conversationId, contextInputTokens);
  }

  /** step 结算：记录该 step 首个请求的实报值；由 StepExecutor 显式调用。 */
  async recordStepFinished(
    conversationId: string,
    step: { index: number; anchorInputTokens?: number; contextInputTokens?: number },
  ): Promise<void> {
    await this.contextState.recordStepFinished(conversationId, step);
  }

  /** Turn 终态：提交或丢弃 usage 锚点；由 TurnRecorder 显式调用。 */
  async recordTurnFinished(conversationId: string, outcome: TurnOutcome): Promise<void> {
    await this.contextState.recordTurnFinished(conversationId, outcome);
  }

  private resolveBudget(): ResolvedContextBudget {
    if (this.fixedBudget !== undefined) return this.fixedBudget;
    const modelCapacityTokens = this.modelCapacityTokens?.();
    return modelCapacityTokens === undefined
      ? resolveContextBudget()
      : resolveContextBudget(contextBudgetPolicyForModel(modelCapacityTokens));
  }

  /** 只有达到清理触发点且净节省达到门槛时才替换请求；重建后重复同一判断。 */
  private pruneIfWorthwhile(
    request: ContextModelRequest,
    tokens: number,
    estimateTokens: (request: ContextModelRequest) => number,
    budget: ResolvedContextBudget,
    options: {
      force?: boolean;
      targetTokens?: number;
      policy?: ToolResultPruningPolicy;
    } = {},
  ): {
    request: ContextModelRequest;
    prunedCount: number;
    prunedToolCallIds: readonly string[];
    savedTokens: number;
  } {
    if (!options.force && tokens < budget.pruneAt) {
      return {
        request,
        prunedCount: 0,
        prunedToolCallIds: [],
        savedTokens: 0,
      };
    }
    const result = pruneOldToolResults({
      request,
      targetTokens: options.targetTokens ?? budget.pruneTarget,
      policy: options.policy ?? this.toolResultPruning,
      estimateTokens,
    });
    if (!options.force && result.savedTokens < budget.minPruneSaving) {
      return {
        request,
        prunedCount: 0,
        prunedToolCallIds: [],
        savedTokens: 0,
      };
    }
    return {
      request: result.request,
      prunedCount: result.prunedCount,
      prunedToolCallIds: result.prunedToolCallIds,
      savedTokens: result.savedTokens,
    };
  }
}

function manualCompactionResult(
  compaction: PreparedContext["compaction"],
  usage: ContextUsage,
): ManualCompactionResult {
  switch (compaction.status) {
    case "compacted":
      return { status: "compacted", usage };
    case "skipped":
      return { status: "skipped", reason: compaction.reason };
    case "failed":
      return { status: "failed", errorText: compaction.errorText, usage };
    case "aborted":
      return { status: "aborted" };
  }
}

function normalizeCompactionInstructions(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MANUAL_COMPACTION_INSTRUCTIONS_MAX_CHARS) {
    throw new Error(`压缩指令不能超过 ${MANUAL_COMPACTION_INSTRUCTIONS_MAX_CHARS} 个字符`);
  }
  return trimmed;
}

/** 压缩路径取消“最近结果”保护：保留尾段中的可清结果按目标清理，关键结果由摘要承载。 */
function compactionToolResultPruning(policy: ToolResultPruningPolicy): ToolResultPruningPolicy {
  return {
    ...policy,
    protectedRecentResults: 0,
    protectedRecentMessages: 0,
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "上下文状态写入失败";
}
