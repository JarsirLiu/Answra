/** 通用摘要压缩用例：读取检查点、选择旧消息、调用模型并写回新检查点。 */
import type { ConversationMessage } from "@answra/shared";
import { isContextOverflowError } from "../../model/contextOverflow";
import {
  type ContextCheckpoint,
  cloneContextCheckpoint,
  latestCheckpoint,
} from "../../transcript/contextCheckpoint";
import type { ContextState } from "../../transcript/contextState";
import { DEFAULT_SUMMARY_MAX_TOKENS } from "../budget";
import { estimateTextTokens, truncateTextToTokenBudget } from "../tokenEstimate";
import { type CompactionSkipReason, decideCompaction } from "./plan";
import { buildSummaryPrompt, buildSummaryShorteningPrompt } from "./prompt";
import { dropOldestSummaryMessage, renderMessagesForSummary } from "./transcript";
import type { CompactionView } from "./view";

export interface SummaryGeneratorInput {
  prompt: string;
  signal?: AbortSignal;
}

export type SummaryGenerator = (input: SummaryGeneratorInput) => Promise<string>;

export type CompactionAttempt =
  | {
      status: "compacted";
      state: ContextState;
      summarizedMessages: number;
      retainedUserMessages: number;
    }
  | { status: "skipped"; reason: CompactionSkipReason };

export async function compactContext({
  view,
  state,
  triggerTokens,
  retainedUserTokens,
  force = false,
  instructions,
  summaryMaxTokens = DEFAULT_SUMMARY_MAX_TOKENS,
  generate,
  signal,
  now = () => new Date(),
  onStarted,
}: {
  view: CompactionView;
  state: ContextState | undefined;
  triggerTokens: number;
  /** 压缩后以原始消息保留的最近用户消息 token 预算。 */
  retainedUserTokens: number;
  /** 手动压缩跳过触发点判断。 */
  force?: boolean;
  /** 摘要输出上限；超过时先请求模型缩短，再确定性截断。 */
  summaryMaxTokens?: number;
  /** 手动压缩的一次性摘要偏好；自动与超限恢复不传。 */
  instructions?: string;
  generate: SummaryGenerator;
  signal?: AbortSignal;
  now?: () => Date;
  onStarted?: () => Promise<void>;
}): Promise<CompactionAttempt> {
  const previous = latestCheckpoint(state);
  const decision = decideCompaction({
    view,
    checkpoint: previous,
    triggerTokens,
    retainedUserTokens,
    force,
  });
  if (decision.status === "skip") return { status: "skipped", reason: decision.reason };
  const plan = decision.plan;
  await onStarted?.();
  let messagesToSummarize = [...plan.messagesToSummarize];
  let omittedMessages = 0;
  let summary: string;
  for (;;) {
    const prompt = buildSummaryPrompt({
      ...(previous ? { previousSummary: previous.summary } : {}),
      transcript: renderMessagesForSummary({
        messages: messagesToSummarize,
        prunedToolCallIds: view.prunedToolCallIds,
      }),
      omittedMessages,
      ...(instructions ? { instructions } : {}),
    });
    try {
      summary = (await generate({ prompt, ...(signal ? { signal } : {}) })).trim();
      break;
    } catch (error) {
      if (!isContextOverflowError(error)) throw error;
      const truncated = dropOldestSummaryMessage(messagesToSummarize);
      if (!truncated) throw error;
      omittedMessages += 1;
      messagesToSummarize = truncated;
    }
  }
  if (!summary) throw new Error("上下文摘要为空");
  summary = await enforceSummaryBudget({
    summary,
    maxTokens: summaryMaxTokens,
    generate,
    ...(signal ? { signal } : {}),
  });
  const checkpoint = createCheckpoint({
    summary,
    previous,
    summarized: plan.messagesToSummarize,
    retainedUserMessages: plan.retainedUserMessages,
    ...(view.activeMessageId === undefined ? {} : { activeMessageId: view.activeMessageId }),
    ...(instructions ? { instructions } : {}),
    now,
  });
  // 摘要改变模型投影，旧 usage 锚点不再对应当前上下文。
  const { usageAnchor: _usageAnchor, ...base } = state ?? { checkpoints: [] };
  return {
    status: "compacted",
    state: {
      ...base,
      checkpoints: [...base.checkpoints, checkpoint],
    },
    summarizedMessages: plan.messagesToSummarize.length,
    retainedUserMessages: plan.retainedUserMessages.length,
  };
}

/** 摘要超限时先让模型缩短；缩短失败再按预算硬截断并标注。 */
async function enforceSummaryBudget({
  summary,
  maxTokens,
  generate,
  signal,
}: {
  summary: string;
  maxTokens: number;
  generate: SummaryGenerator;
  signal?: AbortSignal;
}): Promise<string> {
  if (estimateTextTokens(summary) <= maxTokens) return summary;
  let candidate = summary;
  try {
    const shortened = (
      await generate({
        prompt: buildSummaryShorteningPrompt({ summary, maxTokens }),
        ...(signal ? { signal } : {}),
      })
    ).trim();
    if (shortened) {
      candidate = shortened;
      if (estimateTextTokens(shortened) <= maxTokens) return shortened;
    }
  } catch (error) {
    if (signal?.aborted) throw error;
    // 缩短请求失败时退化为确定性截断，不能把超长摘要写进检查点。
    console.warn("[context-compaction] summary shortening failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  const marker = "\n\n[摘要因长度限制已截断]";
  const contentBudget = Math.max(1, maxTokens - estimateTextTokens(marker));
  const truncated = truncateTextToTokenBudget(candidate, contentBudget).trimEnd();
  return `${truncated}${marker}`;
}

function createCheckpoint({
  summary,
  previous,
  summarized,
  retainedUserMessages,
  activeMessageId,
  instructions,
  now,
}: {
  summary: string;
  previous: ContextCheckpoint | undefined;
  summarized: readonly ConversationMessage[];
  retainedUserMessages: readonly ConversationMessage[];
  /** 压缩时仍在流式写入的消息：边界必须显示在它之前，否则会钉在 transcript 末尾。 */
  activeMessageId?: string;
  instructions?: string;
  now: () => Date;
}): ContextCheckpoint {
  const last = summarized.at(-1);
  if (!last) throw new Error("没有可摘要的消息");
  const boundaryBeforeActive = activeMessageId !== undefined && activeMessageId === last.id;
  return cloneContextCheckpoint({
    summary,
    throughMessageId: last.id,
    ...(boundaryBeforeActive ? { anchorSide: "before" as const } : {}),
    createdAt: now().toISOString(),
    messageCount: (previous?.messageCount ?? 0) + summarized.length,
    ...(retainedUserMessages.length > 0 ? { retainedUserMessages: [...retainedUserMessages] } : {}),
    ...(instructions ? { instructions } : {}),
  });
}
