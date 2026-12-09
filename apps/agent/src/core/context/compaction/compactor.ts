/** 自动摘要压缩的运行时编排：判定、写 compaction 条目、生命周期与失败回退。 */
import { randomUUID } from "node:crypto";
import type { CompactionReason, ContextCompactionTrigger } from "@answra/shared";
import { compactionItemId } from "@answra/shared/schema";
import type { SequencedContextMessage } from "../../transcript/contextMessage";
import type { ContextState } from "../../transcript/contextState";
import type {
  ContextCompactionRecord,
  ContextTranscript,
} from "../../transcript/contextTranscript";
import type { SessionItemDraft } from "../../transcript/itemStore";
import type { ContextStateStore } from "../usageAnchor";
import { type CompactionItemPayload, compactContext, type SummaryGeneratorInput } from "./compact";
import {
  markContextCompactionAborted,
  markContextCompactionFailed,
  markContextCompactionSucceeded,
  startContextCompaction,
} from "./lifecycle";
import type { CompactionSkipReason } from "./plan";
import type { CompactionView } from "./view";

export interface ContextSummaryRequest extends SummaryGeneratorInput {
  accessToken: string;
}

export type ContextSummaryGenerator = (input: ContextSummaryRequest) => Promise<string>;

export interface ContextCompactorOptions {
  /** 上下文读取面：压缩边界与消息只从条目派生。 */
  transcript: ContextTranscript;
  /**
   * compaction 条目的唯一写入口；`seq` 由存储在事务内分配。
   *
   * 刻意不暴露 `SessionItemStore`：压缩条目必须与普通条目走同一条漏斗
   * （写条目 → 发布 durable 帧 → 推进快照 `lastSeq`），否则宿主游标会落后于真实条目。
   */
  appendCompactionItem: (conversationId: string, draft: SessionItemDraft) => Promise<void>;
  /** 压缩生命周期、失败熔断与 usage 锚点；不参与正文。 */
  contextState: ContextStateStore;
  generate: ContextSummaryGenerator;
  /** 状态已落库后通知宿主推送快照；缺省不推送。 */
  onStatus?: (conversationId: string) => void | Promise<void>;
  now?: () => Date;
  /** 操作 id 来源；手动压缩由 Scheduler 传入，自动压缩缺省用随机 UUID。 */
  createOperationId?: () => string;
}

const COMPACTION_FAILURE_LIMIT = 3;
const COMPACTION_RETRY_COOLDOWN_MS = 5 * 60_000;

export type ContextCompactionOutcome =
  | { status: "compacted"; summarizedMessages: number; retainedUserMessages: number }
  | { status: "skipped"; reason: CompactionSkipReason | "breaker-open" | "disabled" }
  | { status: "failed"; errorText: string }
  | { status: "aborted" };

export interface ContextCompactionRequest {
  conversationId: string;
  getAccessToken: () => Promise<string>;
  signal?: AbortSignal;
  trigger?: ContextCompactionTrigger;
  /** 抖动来源；缺省按 manual → manual、其余 → threshold 推导。 */
  reason?: CompactionReason;
  /** 手动压缩由 Scheduler 提供；自动压缩缺省时本地生成。 */
  operationId?: string;
  /** 摘要压缩触发点；由 ContextPreparation 按真实模型请求预算传入。 */
  triggerTokens: number;
  /** 压缩后以原始消息保留的最近用户消息 token 预算；由 resolved budget 传入。 */
  retainedUserTokens: number;
  /** 压缩后整个上下文的目标 token；决定原样保留的尾段。 */
  postCompactTarget: number;
  /** 清理后的最终模型请求 token；有 provider 实报下界时取估算与实报的较大值。 */
  finalRequestTokens: number;
  /** 触发判定的本地估算；与 `finalRequestTokens` 可能被 provider 实报下界抬高。 */
  estimatedTokens: number;
  /** 触发判定采用的 provider 实报（锚点或最近一次请求）；缺省表示没有可用实报。 */
  measuredTokens?: number;
  /** 最终模型请求已清理的 toolCallId；摘要渲染必须应用同一水印。 */
  prunedToolCallIds: readonly string[];
  /** 摘要输出上限；缺省使用基准值。 */
  summaryMaxTokens?: number;
  /** 摘要 prompt 的输入 token 上限；由 ContextPreparation 按 inputLimit 传入。 */
  summaryInputLimit: number;
  /** 手动压缩跳过触发点判断；只要边界之后仍有消息就允许压缩。 */
  force?: boolean;
  /** 手动压缩的一次性摘要偏好；自动与超限兜底不传。 */
  instructions?: string;
  /** 手动压缩与 provider-overflow 恢复可越过失败熔断；阈值触发的自动压缩不得越过。 */
  bypassFailureBreaker?: boolean;
}

export class ContextCompactor {
  private readonly transcript: ContextTranscript;
  private readonly appendCompactionItem: ContextCompactorOptions["appendCompactionItem"];
  private readonly contextState: ContextStateStore;
  private readonly generate: ContextSummaryGenerator;
  private readonly onStatus?: ContextCompactorOptions["onStatus"];
  private readonly now: () => Date;
  private readonly createOperationId: () => string;

  constructor({
    transcript,
    appendCompactionItem,
    contextState,
    generate,
    onStatus,
    now = () => new Date(),
    createOperationId = () => randomUUID(),
  }: ContextCompactorOptions) {
    this.transcript = transcript;
    this.appendCompactionItem = appendCompactionItem;
    this.contextState = contextState;
    this.generate = generate;
    this.onStatus = onStatus;
    this.now = now;
    this.createOperationId = createOperationId;
  }

  /** 执行摘要压缩；跳过、失败与取消都以显式结果返回。 */
  async prepare({
    conversationId,
    getAccessToken,
    signal,
    trigger = "auto",
    reason,
    operationId,
    triggerTokens,
    retainedUserTokens,
    postCompactTarget,
    summaryInputLimit,
    finalRequestTokens,
    estimatedTokens,
    measuredTokens,
    prunedToolCallIds,
    summaryMaxTokens,
    force,
    instructions,
    bypassFailureBreaker = false,
  }: ContextCompactionRequest): Promise<ContextCompactionOutcome> {
    const { messages, compaction: storedCompaction } =
      await this.transcript.contextFrame(conversationId);
    // 边界缺失或越界都按“没有压缩”自愈：不能永久跳过，也不能把消息切在中间。
    const compaction = validCompaction(storedCompaction, messages);
    const activeMessageId = activeMessageIdOf(messages);
    const view: CompactionView = {
      messages,
      ...(activeMessageId === undefined ? {} : { activeMessageId }),
      finalRequestTokens,
      prunedToolCallIds: new Set(prunedToolCallIds),
    };
    let state = (await this.contextState.loadContextState(conversationId)) ?? {};
    if (!bypassFailureBreaker && this.isFailureBreakerOpen(state)) {
      return { status: "skipped", reason: "breaker-open" };
    }
    // 只有“曾写过压缩但边界坏了”才清锚点；从未压缩过时锚点仍然有效。
    if (
      storedCompaction !== undefined &&
      compaction === undefined &&
      state.usageAnchor !== undefined
    ) {
      state = clearUsageAnchor(state);
      await this.persist(conversationId, state);
    }
    const effectiveReason = reason ?? (trigger === "manual" ? "manual" : "threshold");
    try {
      const result = await compactContext({
        view,
        compaction,
        state,
        triggerTokens,
        retainedUserTokens,
        postCompactTarget,
        summaryInputLimit,
        force: force === true,
        ...(summaryMaxTokens === undefined ? {} : { summaryMaxTokens }),
        ...(instructions === undefined ? {} : { instructions }),
        trigger,
        reason: effectiveReason,
        signal,
        generate: async (input) =>
          this.generate({
            ...input,
            accessToken: await getAccessToken(),
          }),
        onStarted: async () => {
          state = {
            ...state,
            compaction: startContextCompaction({
              previous: state.compaction,
              trigger,
              reason: effectiveReason,
              estimatedTokens,
              ...(measuredTokens === undefined ? {} : { measuredTokens }),
              triggerTokens,
              now: this.now,
            }),
          };
          await this.persist(conversationId, state);
        },
      });
      if (result.status === "skipped") return result;
      const status = state.compaction;
      if (!status) throw new Error("上下文压缩状态未开启");
      await this.writeCompactionItem(
        conversationId,
        operationId ?? this.createOperationId(),
        result.payload,
      );
      const {
        compactionFailureCount: _failureCount,
        compactionRetryAt: _retryAt,
        ...successState
      } = result.state;
      const nextState: ContextState = {
        ...successState,
        compaction: markContextCompactionSucceeded(status, result.summarizedMessages, this.now),
      };
      await this.persist(conversationId, nextState);
      return {
        status: "compacted",
        summarizedMessages: result.summarizedMessages,
        retainedUserMessages: result.retainedUserMessages,
      };
    } catch (error) {
      if (isAbortError(error)) {
        await this.recordAborted(conversationId, state);
        return { status: "aborted" };
      }
      await this.recordFailure(conversationId, state, error, {
        countFailure: trigger !== "manual",
      });
      return { status: "failed", errorText: errorText(error) };
    }
  }

  /**
   * 压缩成功先写条目再写状态；条目是权威事实，重启后从条目重建边界。
   *
   * 写入口由宿主注入，必须与普通条目共用同一条漏斗：写条目、发布 durable 帧、
   * 推进快照 `lastSeq` 三件事不能只做第一件。
   */
  private async writeCompactionItem(
    conversationId: string,
    operationId: string,
    payload: CompactionItemPayload,
  ): Promise<void> {
    await this.appendCompactionItem(conversationId, {
      itemId: compactionItemId(operationId),
      status: "complete",
      createdAt: this.now().toISOString(),
      payload,
    });
  }

  private isFailureBreakerOpen(state: ContextState): boolean {
    const failures = state.compactionFailureCount ?? 0;
    if (failures < COMPACTION_FAILURE_LIMIT || state.compactionRetryAt === undefined) return false;
    const retryAt = Date.parse(state.compactionRetryAt);
    return Number.isFinite(retryAt) && retryAt > this.now().getTime();
  }

  private async persist(conversationId: string, state: ContextState): Promise<void> {
    await this.contextState.saveContextState(conversationId, state);
    if (this.onStatus === undefined) return;
    try {
      await this.onStatus(conversationId);
    } catch (error) {
      console.error("[context-compaction] snapshot publish failed", {
        conversationId,
        error: errorText(error),
      });
    }
  }

  /** 压缩失败：更新失败计数与终态，达到上限时写入熔断重试时间。 */
  private async recordFailure(
    conversationId: string,
    state: ContextState,
    error: unknown,
    { countFailure }: { countFailure: boolean },
  ): Promise<void> {
    const status = state.compaction;
    if (status?.state !== "started") {
      console.warn("[context-compaction] failed before lifecycle started", {
        conversationId,
        error: errorText(error),
      });
      return;
    }
    const {
      compactionFailureCount: previousFailureCount,
      compactionRetryAt: previousRetryAt,
      ...base
    } = state;
    const failureCount = countFailure ? (previousFailureCount ?? 0) + 1 : previousFailureCount;
    const retryAt =
      countFailure && failureCount !== undefined && failureCount >= COMPACTION_FAILURE_LIMIT
        ? new Date(this.now().getTime() + COMPACTION_RETRY_COOLDOWN_MS).toISOString()
        : previousRetryAt;
    const failed = {
      ...base,
      ...(failureCount === undefined ? {} : { compactionFailureCount: failureCount }),
      ...(retryAt === undefined ? {} : { compactionRetryAt: retryAt }),
      compaction: markContextCompactionFailed(status, errorText(error), this.now),
    };
    try {
      await this.persist(conversationId, failed);
    } catch (persistError) {
      console.error("[context-compaction] failed to persist failure state", {
        conversationId,
        error: errorText(persistError),
      });
    }
  }

  private async recordAborted(conversationId: string, state: ContextState): Promise<void> {
    const status = state.compaction;
    if (status?.state !== "started") return;
    try {
      await this.persist(conversationId, {
        ...state,
        compaction: markContextCompactionAborted(status, this.now),
      });
    } catch (persistError) {
      console.error("[context-compaction] failed to persist aborted state", {
        conversationId,
        error: errorText(persistError),
      });
    }
  }
}

/**
 * 边界必须命中某条消息的末条目 `seq`；否则视为没有压缩，下一次请求重新压缩。
 *
 * 旧数据里可能有指向已删除消息的旁路检查点，`ContextTranscript` 已先行丢弃，
 * 这里只处理 `throughSeq` 越界或落在消息中间的条目。
 */
function validCompaction(
  compaction: ContextCompactionRecord | undefined,
  messages: readonly SequencedContextMessage[],
): ContextCompactionRecord | undefined {
  if (compaction === undefined) return undefined;
  return messages.some((entry) => entry.lastSeq === compaction.throughSeq) ? compaction : undefined;
}

/** 仍在流式写入的消息；`activeMessageId` 必须整条留在尾段。 */
function activeMessageIdOf(messages: readonly SequencedContextMessage[]): string | undefined {
  const last = messages.at(-1);
  return last?.message.status === "streaming" ? last.message.id : undefined;
}

function clearUsageAnchor(state: ContextState): ContextState {
  const { usageAnchor: _usageAnchor, ...rest } = state;
  return rest;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "上下文压缩失败";
}
