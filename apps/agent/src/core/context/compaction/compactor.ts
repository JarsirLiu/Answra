/** 自动摘要压缩的运行时编排：状态推送、检查点保存和失败回退。 */
import type {
  CompactionReason,
  ContextCompactionTrigger,
  ConversationSnapshot,
} from "@answra/shared";
import type { ContextState } from "../../transcript/contextState";
import type { ConversationStore } from "../../transcript/store";
import { compactContext, type SummaryGeneratorInput } from "./compact";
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
  store: ConversationStore;
  generate: ContextSummaryGenerator;
  onSnapshot?: (snapshot: ConversationSnapshot) => void | Promise<void>;
  now?: () => Date;
}

const COMPACTION_FAILURE_LIMIT = 3;
const COMPACTION_RETRY_COOLDOWN_MS = 5 * 60_000;

export type ContextCompactionOutcome =
  | { status: "compacted"; summarizedMessages: number; retainedUserMessages: number }
  | { status: "skipped"; reason: CompactionSkipReason | "breaker-open" }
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
  /** 手动压缩跳过触发点判断；只要 checkpoint 之后仍有消息就允许压缩。 */
  force?: boolean;
  /** 手动压缩的一次性摘要偏好；自动与超限兜底不传。 */
  instructions?: string;
  /** 手动压缩与 provider-overflow 恢复可越过失败熔断；阈值触发的自动压缩不得越过。 */
  bypassFailureBreaker?: boolean;
}

export class ContextCompactor {
  private readonly store: ConversationStore;
  private readonly generate: ContextSummaryGenerator;
  private readonly onSnapshot?: ContextCompactorOptions["onSnapshot"];
  private readonly now: () => Date;

  constructor({ store, generate, onSnapshot, now = () => new Date() }: ContextCompactorOptions) {
    this.store = store;
    this.generate = generate;
    this.onSnapshot = onSnapshot;
    this.now = now;
  }

  /** 执行摘要压缩；跳过、失败与取消都以显式结果返回。 */
  async prepare({
    conversationId,
    getAccessToken,
    signal,
    trigger = "auto",
    reason,
    triggerTokens,
    retainedUserTokens,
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
    const snapshot = await this.store.load(conversationId);
    const view: CompactionView = {
      messages: snapshot.messages,
      ...(snapshot.activeMessageId === undefined
        ? {}
        : { activeMessageId: snapshot.activeMessageId }),
      finalRequestTokens,
      prunedToolCallIds: new Set(prunedToolCallIds),
    };
    let state = (await this.store.loadContextState(conversationId)) ?? { checkpoints: [] };
    if (!bypassFailureBreaker && this.isFailureBreakerOpen(state)) {
      return { status: "skipped", reason: "breaker-open" };
    }
    try {
      const result = await compactContext({
        view,
        state,
        triggerTokens,
        retainedUserTokens,
        summaryInputLimit,
        force: force === true,
        ...(summaryMaxTokens === undefined ? {} : { summaryMaxTokens }),
        ...(instructions === undefined ? {} : { instructions }),
        signal,
        now: this.now,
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
              reason: reason ?? (trigger === "manual" ? "manual" : "threshold"),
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

  private isFailureBreakerOpen(state: ContextState): boolean {
    const failures = state.compactionFailureCount ?? 0;
    if (failures < COMPACTION_FAILURE_LIMIT || state.compactionRetryAt === undefined) return false;
    const retryAt = Date.parse(state.compactionRetryAt);
    return Number.isFinite(retryAt) && retryAt > this.now().getTime();
  }

  private async persist(conversationId: string, state: ContextState): Promise<void> {
    await this.store.saveContextState(conversationId, state);
    if (!this.onSnapshot) return;
    try {
      await this.onSnapshot(await this.store.load(conversationId));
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

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "上下文压缩失败";
}
