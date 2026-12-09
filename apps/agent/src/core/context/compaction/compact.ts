/** 通用摘要压缩用例：选择待摘要区间、调用模型并生成一条 compaction 条目载荷。 */
import type { CompactionReason, ContextCompactionTrigger } from "@answra/shared";
import type { SessionItemPayload } from "@answra/shared/schema";
import { isContextOverflowError } from "../../model/contextOverflow";
import type { ContextState } from "../../transcript/contextState";
import type { ContextCompactionRecord } from "../../transcript/contextTranscript";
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

export type CompactionItemPayload = Extract<SessionItemPayload, { kind: "compaction" }>;

export type CompactionAttempt =
  | {
      status: "compacted";
      state: ContextState;
      payload: CompactionItemPayload;
      summarizedMessages: number;
      retainedUserMessages: number;
    }
  | { status: "skipped"; reason: CompactionSkipReason };

export async function compactContext({
  view,
  compaction,
  state,
  triggerTokens,
  retainedUserTokens,
  postCompactTarget,
  summaryInputLimit,
  force = false,
  instructions,
  trigger,
  reason,
  summaryMaxTokens = DEFAULT_SUMMARY_MAX_TOKENS,
  generate,
  signal,
  onStarted,
}: {
  view: CompactionView;
  /** 上一次成功压缩；缺省表示全部消息都未压缩。 */
  compaction: ContextCompactionRecord | undefined;
  state: ContextState | undefined;
  triggerTokens: number;
  /** 压缩后以原始消息保留的最近用户消息 token 预算。 */
  retainedUserTokens: number;
  /** 压缩后整个上下文的目标 token；决定原样保留的尾段。 */
  postCompactTarget: number;
  /** 摘要 prompt 允许占用的输入 token 上限（含固定提示开销）。 */
  summaryInputLimit: number;
  /** 手动压缩跳过触发点判断。 */
  force?: boolean;
  /** 摘要输出上限；超过时先请求模型缩短，再确定性截断。 */
  summaryMaxTokens?: number;
  /** 手动压缩的一次性摘要偏好；自动与超限恢复不传。 */
  instructions?: string;
  trigger: ContextCompactionTrigger;
  reason?: CompactionReason;
  generate: SummaryGenerator;
  signal?: AbortSignal;
  onStarted?: () => Promise<void>;
}): Promise<CompactionAttempt> {
  const decision = decideCompaction({
    view,
    compaction,
    triggerTokens,
    retainedUserTokens,
    postCompactTarget,
    summaryMaxTokens,
    force,
  });
  if (decision.status === "skip") return { status: "skipped", reason: decision.reason };
  const plan = decision.plan;
  await onStarted?.();

  // 固定提示开销（含旧摘要、手动指令与「已省略 N 条」段落）先扣掉，剩余才是 transcript 预算。
  // 省略段落的字数随 N 增长，这里用可能的最大消息数做上界，避免实际 prompt 比预算多一截。
  const promptOverhead = estimateTextTokens(
    buildSummaryPrompt({
      ...(compaction ? { previousSummary: compaction.summary } : {}),
      transcript: "",
      omittedMessages: plan.messagesToSummarize.length,
      ...(instructions ? { instructions } : {}),
    }),
  );
  let transcriptTokens = Math.max(1, summaryInputLimit - promptOverhead);
  let summaryInput = planSummaryInput({
    messages: plan.messagesToSummarize.map((entry) => entry.message),
    prunedToolCallIds: view.prunedToolCallIds,
    transcriptTokens,
  });
  let summary: string;
  for (let attempt = 0; ; attempt += 1) {
    const prompt = buildSummaryPrompt({
      ...(compaction ? { previousSummary: compaction.summary } : {}),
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
        messages: plan.messagesToSummarize.map((entry) => entry.message),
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

  const payload: CompactionItemPayload = {
    kind: "compaction",
    summary,
    throughSeq: plan.throughSeq,
    throughMessageId: plan.throughMessageId,
    ...(plan.retainedUserItemIds.length > 0
      ? { retainedUserItemIds: [...plan.retainedUserItemIds] }
      : {}),
    messageCount: (compaction?.messageCount ?? 0) + plan.messagesToSummarize.length,
    ...(summaryInput.omittedMessages > 0 ? { omittedMessages: summaryInput.omittedMessages } : {}),
    ...(summaryInput.truncatedNewest ? { summaryInputTruncated: true } : {}),
    ...(instructions ? { instructions } : {}),
    trigger,
    ...(reason === undefined ? {} : { reason }),
  };
  // 摘要改变模型投影，旧 usage 锚点不再对应当前上下文。
  const { usageAnchor: _usageAnchor, ...base } = state ?? {};
  return {
    status: "compacted",
    state: base,
    payload,
    summarizedMessages: summaryInput.includedMessages,
    retainedUserMessages: plan.retainedUserItemIds.length,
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
    // 缩短请求失败时退化为确定性截断，不能把超长摘要写成压缩事实。
    console.warn("[context-compaction] summary shortening failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  const marker = "\n\n[摘要因长度限制已截断]";
  const contentBudget = Math.max(1, maxTokens - estimateTextTokens(marker));
  const truncated = truncateTextToTokenBudget(candidate, contentBudget).trimEnd();
  return `${truncated}${marker}`;
}
