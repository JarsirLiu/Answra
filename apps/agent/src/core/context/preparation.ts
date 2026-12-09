/** 上下文准备编排：装配阶段管线、在管线前后套用水印，并写回用量与清理状态。 */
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
  type ContextModelRequest,
  contextBudgetPolicyForModel,
  type ResolvedContextBudget,
  resolveContextBudget,
} from "./budget";
import type { ContextCompactionOutcome, ContextCompactor } from "./compaction/compactor";
import type { ContextConvergenceStage, ContextStageEvidence } from "./convergence/contract";
import { ContextConvergencePipeline } from "./convergence/pipeline";
import { defaultConvergenceStages } from "./convergence/stages";
import {
  assertToolResultPruningPolicy,
  DEFAULT_TOOL_RESULT_PRUNING_POLICY,
  type ToolResultPruningPolicy,
} from "./pruning/policy";
import { applyPrunedToolResults } from "./pruning/prune";
import { assertRequestWithinLimit } from "./requestGate";
import { estimateContextRequestTokens } from "./tokenEstimate";
import type { ContextStateStore } from "./usageAnchor";
import { ContextStateCoordinator } from "./usageState";

export interface ContextPreparationOptions {
  compactor: ContextCompactor;
  contextStateStore: ContextStateStore;
  budget?: ContextBudgetPolicy;
  /** 模型端点的总容量；优先级低于显式 budget，高于内置基准预算。 */
  modelCapacityTokens?: () => number | undefined;
  toolResultPruning?: ToolResultPruningPolicy;
  /** 是否清理旧工具结果（阈值清理与降级时的清空）；默认关闭，清理会改变模型可见的上下文。 */
  pruneToolResults?: boolean;
  /** 覆盖默认阶段管线；缺省使用 `defaultConvergenceStages`。 */
  stages?: readonly ContextConvergenceStage[];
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
  /** 手动压缩与 provider-overflow 恢复可越过失败熔断；阈值触发的自动压缩不得越过。 */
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
  compaction: ContextCompactionOutcome;
  usage: ContextUsage;
  /** 最终请求的 token 估算；恢复路径据此判断请求是否真的变小。 */
  finalTokens: number;
}

/** 唯一编排入口：阶段顺序在管线里，这里只管水印套用、状态写回与通知。 */
export class ContextPreparation {
  private readonly pipeline: ContextConvergencePipeline;
  private readonly fixedBudget?: ResolvedContextBudget;
  private readonly modelCapacityTokens?: () => number | undefined;
  private readonly contextState: ContextStateCoordinator;
  private readonly store: ContextStateStore;
  private readonly now: () => Date;

  constructor({
    compactor,
    contextStateStore,
    budget,
    modelCapacityTokens,
    toolResultPruning = DEFAULT_TOOL_RESULT_PRUNING_POLICY,
    pruneToolResults = false,
    stages,
    now = () => new Date(),
  }: ContextPreparationOptions) {
    assertToolResultPruningPolicy(toolResultPruning);
    this.fixedBudget = budget === undefined ? undefined : resolveContextBudget(budget);
    this.modelCapacityTokens = modelCapacityTokens;
    this.store = contextStateStore;
    this.now = now;
    this.pipeline = new ContextConvergencePipeline(
      stages ??
        defaultConvergenceStages({
          compactor,
          pruningPolicy: toolResultPruning,
          pruneToolResults,
        }),
    );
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
    assertRequestWithinLimit(request, this.resolveBudget());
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

  private async prepare(input: ContextPreparationRequest): Promise<PreparedContext> {
    const budget = this.resolveBudget();
    const state = await this.store.loadContextState(input.conversationId);
    const anchor = state?.usageAnchor;
    const watermark = state?.prunedToolCallIds ?? [];
    // 领域重建的请求可能重新带上已清理结果，进管线前、出管线后各套一次水印（幂等）。
    const applied = applyPrunedToolResults({ request: input.modelRequest, toolCallIds: watermark });

    const converged = await this.pipeline.run({
      conversationId: input.conversationId,
      request: applied.request,
      budget,
      anchor,
      watermark,
      command: {
        ...(input.trigger === undefined ? {} : { trigger: input.trigger }),
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        ...(input.operationId === undefined ? {} : { operationId: input.operationId }),
        force: input.forceCompact === true,
        bypassFailureBreaker: input.bypassFailureBreaker === true,
        ...(input.compactionInstructions === undefined
          ? {}
          : { instructions: input.compactionInstructions }),
      },
      getAccessToken: input.getAccessToken,
      rebuild: input.rebuild,
      measuredInputTokens: this.contextState.latestMeasuredInputTokens(input.conversationId),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });

    const compaction = compactionOutcome(converged.evidence);
    // 压缩重写了投影：压缩前的实报不能再作为下一步判定的下界，否则同一 Turn 会连压两次。
    if (compaction.status === "compacted") {
      this.contextState.discardMeasuredInputTokens(input.conversationId);
    }
    const finalTokens = estimateContextRequestTokens(converged.request);
    const updatedAt = this.now().toISOString();
    const usage = nextContextUsage({
      compaction,
      previous: state?.usage,
      contextWindow: budget.modelCapacityTokens,
      usedTokens: finalTokens,
      updatedAt,
    });
    const pruning = lastPruning(converged.evidence);
    await this.contextState.savePreparedStatus(
      input.conversationId,
      usage,
      pruningStatus({
        trigger: input.trigger,
        prunedCount: pruning.prunedCount,
        savedTokens: pruning.savedTokens,
        updatedAt,
      }),
      converged.watermark,
    );

    this.contextState.stage(input.conversationId, {
      estimatedTokens: finalTokens,
      coveredMessages: converged.request.messages.length,
    });
    if (input.onStatus) {
      try {
        await input.onStatus();
      } catch (error) {
        console.warn("[context-preparation] status publish failed", {
          conversationId: input.conversationId,
          error: errorText(error),
        });
      }
    }
    return { request: converged.request, compaction, usage, finalTokens };
  }

  /**
   * provider 超限后的唯一兜底入口：强制压缩、标记 reason 并越过失败熔断。
   * 只有“重跑可能取得进展”（完成压缩，或请求确实变小）才返回可重试请求。
   */
  async recoverRequest(
    request: Omit<ContextPreparationRequest, "forceCompact" | "bypassFailureBreaker" | "reason">,
  ): Promise<ContextModelRequest | undefined> {
    const before = estimateContextRequestTokens(request.modelRequest);
    const prepared = await this.prepare({
      ...request,
      forceCompact: true,
      reason: "provider-overflow",
      bypassFailureBreaker: true,
    });
    return prepared.compaction.status === "compacted" || prepared.finalTokens < before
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
}

/** 取最后一次压缩结果；管线未包含压缩阶段时明确标记为关闭，而不是伪装成阈值跳过。 */
function compactionOutcome(evidence: readonly ContextStageEvidence[]): ContextCompactionOutcome {
  for (const item of evidence) {
    if (item.id === "compaction") return item.outcome;
  }
  return { status: "skipped", reason: "disabled" };
}

/** 展示用量：压缩成功时用本次估算；否则沿用上次上报的值与来源。 */
function nextContextUsage({
  compaction,
  previous,
  contextWindow,
  usedTokens,
  updatedAt,
}: {
  compaction: ContextCompactionOutcome;
  previous: ContextUsage | undefined;
  contextWindow: number;
  usedTokens: number;
  updatedAt: string;
}): ContextUsage {
  const estimated: ContextUsage = { contextWindow, usedTokens, source: "estimate", updatedAt };
  if (compaction.status === "compacted") return { ...estimated, source: "compaction" };
  if (previous === undefined) return estimated;
  return {
    ...estimated,
    usedTokens: previous.usedTokens,
    source: previous.source,
    updatedAt: previous.updatedAt,
  };
}

/** 状态里只展示实际生效的那一轮清理：压缩成功后看压缩后的清理，否则看压缩前的阈值清理。 */
function lastPruning(evidence: readonly ContextStageEvidence[]): {
  prunedCount: number;
  savedTokens: number;
} {
  let compactionIndex = -1;
  let compacted = false;
  for (const [index, item] of evidence.entries()) {
    if (item.id !== "compaction") continue;
    compactionIndex = index;
    compacted = item.applied;
  }
  const start = compacted ? compactionIndex + 1 : 0;
  const end = compacted ? evidence.length : compactionIndex < 0 ? evidence.length : compactionIndex;
  for (let index = end - 1; index >= start; index -= 1) {
    const item = evidence[index];
    if (item?.id === "prune") {
      return { prunedCount: item.prunedCount, savedTokens: item.savedTokens };
    }
  }
  return { prunedCount: 0, savedTokens: 0 };
}

function pruningStatus({
  trigger,
  prunedCount,
  savedTokens,
  updatedAt,
}: {
  trigger: ContextCompactionTrigger | undefined;
  prunedCount: number;
  savedTokens: number;
  updatedAt: string;
}): ContextPruningStatus | undefined {
  if (prunedCount <= 0) return undefined;
  return { trigger: trigger ?? "auto", prunedCount, savedTokens, updatedAt };
}

function manualCompactionResult(
  compaction: ContextCompactionOutcome,
  usage: ContextUsage,
): ManualCompactionResult {
  switch (compaction.status) {
    case "compacted":
      return { status: "compacted", usage };
    case "skipped":
      // 公开枚举没有“压缩阶段被移除”；这种配置下只报跳过，不编造具体原因。
      return compaction.reason === "disabled"
        ? { status: "skipped" }
        : { status: "skipped", reason: compaction.reason };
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

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "上下文状态写入失败";
}
