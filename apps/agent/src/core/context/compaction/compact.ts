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
import { planSummaryInput } from "./summaryInput";
import type { CompactionView } from "./view";

/** 摘要输入因 provider 报超限而缩小的次数上限；仍失败才向调用方抛错。 */
const SUMMARY_INPUT_RETRIES = 2;

export interface SummaryGeneratorInput {
  prompt: string;
  /** 单次摘要输出上限；与输入预算分开，避免模型先产出超长摘要。 */
  maxOutputTokens: number;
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
  summaryInputLimit,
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
  /** 摘要 prompt 允许占用的输入 token 上限（含固定提示开销）。 */
  summaryInputLimit: number;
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

  // 固定提示开销（含旧摘要、手动指令与「已省略 N 条」段落）先扣掉，剩余才是 transcript 预算。
  // 省略段落的字数随 N 增长，这里用可能的最大消息数做上界，避免实际 prompt 比预算多一截。
  const promptOverhead = estimateTextTokens(
    buildSummaryPrompt({
      ...(previous ? { previousSummary: previous.summary } : {}),
      transcript: "",
      omittedMessages: plan.messagesToSummarize.length,
      ...(instructions ? { instructions } : {}),
    }),
  );
  let transcriptTokens = Math.max(1, summaryInputLimit - promptOverhead);
  let summaryInput = planSummaryInput({
    messages: plan.messagesToSummarize,
    prunedToolCallIds: view.prunedToolCallIds,
    transcriptTokens,
  });
  let summary: string;
  for (let attempt = 0; ; attempt += 1) {
    const prompt = buildSummaryPrompt({
      ...(previous ? { previousSummary: previous.summary } : {}),
      transcript: summaryInput.transcript,
      omittedMessages: summaryInput.omittedMessages,
      ...(instructions ? { instructions } : {}),
    });
    try {
      summary = (
        await generate({
          prompt,
          maxOutputTokens: summaryMaxTokens,
          ...(signal ? { signal } : {}),
        })
      ).trim();
      break;
    } catch (error) {
      if (!isContextOverflowError(error)) throw error;
      // provider 仍报超限：有界缩小 transcript 预算后重试，不再逐条丢消息。
      if (attempt >= SUMMARY_INPUT_RETRIES) throw error;
      transcriptTokens = Math.max(1, Math.floor(transcriptTokens * 0.7));
      summaryInput = planSummaryInput({
        messages: plan.messagesToSummarize,
        prunedToolCallIds: view.prunedToolCallIds,
        transcriptTokens,
      });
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
    omittedMessages: summaryInput.omittedMessages,
    summaryInputTruncated: summaryInput.truncatedNewest,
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
    summarizedMessages: summaryInput.includedMessages,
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
        maxOutputTokens: maxTokens,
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
  omittedMessages,
  summaryInputTruncated,
  activeMessageId,
  instructions,
  now,
}: {
  summary: string;
  previous: ContextCheckpoint | undefined;
  summarized: readonly ConversationMessage[];
  retainedUserMessages: readonly ConversationMessage[];
  /** 因摘要输入预算未进入 prompt 的更旧消息数。 */
  omittedMessages: number;
  /** 最新消息本身超预算、摘要输入被截断。 */
  summaryInputTruncated: boolean;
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
    ...(omittedMessages > 0 ? { omittedMessages } : {}),
    ...(summaryInputTruncated ? { summaryInputTruncated: true } : {}),
    ...(instructions ? { instructions } : {}),
  });
}
