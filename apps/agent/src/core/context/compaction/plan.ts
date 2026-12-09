/**
 * 选择待摘要区间与压缩后原样保留的尾段；切分只按条目 `seq`，不按消息 ID 下标。
 *
 * 边界必须落在消息边界上：被摘要区间的最后一条消息的末条目 `seq` 就是权威边界，
 * 摘要后仍在流式的消息完整留在尾段，绝不切开同一条消息。
 */
import type { SequencedContextMessage } from "../../transcript/contextMessage";
import type { ContextCompactionRecord } from "../../transcript/contextTranscript";
import { estimateMessageTokens } from "../tokenEstimate";
import type { CompactionView } from "./view";

export interface CompactionPlan {
  /** 进入摘要输入的消息；一定是完整消息，且早于尾段。 */
  messagesToSummarize: readonly SequencedContextMessage[];
  /** 摘要后仍以原文投影的尾段；缺省为空。 */
  messagesToKeep: readonly SequencedContextMessage[];
  /** 权威边界：最后一条被摘要消息的末条目 `seq`；由压缩用例写入条目。 */
  throughSeq: number;
  /** 展示锚点：最后一条被摘要消息的 id。 */
  throughMessageId: string;
  /** 摘要后仍以原文投影的用户消息条目 id；只从已摘要区间里挑选。 */
  retainedUserItemIds: readonly string[];
}

export type CompactionSkipReason = "below-threshold" | "insufficient-messages";

export type CompactionPlanDecision =
  | { status: "plan"; plan: CompactionPlan }
  | { status: "skip"; reason: CompactionSkipReason };

interface CompactionPlanInput {
  view: CompactionView;
  /** 上一次成功压缩；缺省表示全部消息都未压缩。 */
  compaction: ContextCompactionRecord | undefined;
  triggerTokens: number;
  /** 压缩后以原始消息保留的最近用户消息 token 预算；由 resolved budget 传入。 */
  retainedUserTokens: number;
  /** 压缩后整个上下文的目标 token；用于确定原样保留的尾段预算。 */
  postCompactTarget: number;
  /** 单次摘要输出预算；尾段预算需要先扣掉它，避免压完仍超目标。 */
  summaryMaxTokens: number;
  /** 手动压缩跳过触发点判断；只要有可摘要消息就允许压缩。 */
  force?: boolean;
}

/** 决定是否压缩以及跳过原因；调用方不得再自行复制这套判定。 */
export function decideCompaction(input: CompactionPlanInput): CompactionPlanDecision {
  if (!input.force && input.view.finalRequestTokens < input.triggerTokens) {
    return { status: "skip", reason: "below-threshold" };
  }
  const previousThrough = input.compaction?.throughSeq ?? 0;
  const pending = input.view.messages.filter((entry) => entry.lastSeq > previousThrough);
  if (pending.length === 0) return { status: "skip", reason: "insufficient-messages" };

  // 强制压缩（手动 / provider 超限恢复）是明确的“现在就要变小”：
  // 不按目标留尾段，只保护仍在流式的消息，否则小会话会出现“尾段装得下 → 无消息可摘要”的空转。
  const tailBudget = input.force
    ? 0
    : Math.max(0, input.postCompactTarget - input.retainedUserTokens - input.summaryMaxTokens);
  const tailStart = tailStartIndex(pending, input.view.activeMessageId, tailBudget);
  const messagesToSummarize = pending.slice(0, tailStart);
  const last = messagesToSummarize.at(-1);
  if (last === undefined) return { status: "skip", reason: "insufficient-messages" };

  return {
    status: "plan",
    plan: {
      messagesToSummarize,
      messagesToKeep: pending.slice(tailStart),
      throughSeq: last.lastSeq,
      throughMessageId: last.message.id,
      retainedUserItemIds: selectRetainedUserItemIds(
        input.view.messages,
        last.lastSeq,
        input.retainedUserTokens,
      ),
    },
  };
}

export function planCompaction(input: CompactionPlanInput): CompactionPlan | undefined {
  const decision = decideCompaction(input);
  return decision.status === "plan" ? decision.plan : undefined;
}

/** 尾段低于这个预算就不保留：只为几条零散消息留尾段，反而削弱摘要收益。 */
const MIN_TAIL_TOKENS = 1_000;

/**
 * 尾段起点：仍在流式的消息必须整条保留，因此优先从它开始；否则按预算从最新往回装。
 *
 * 尾段预算已经扣掉保留用户消息与摘要预算；预算不足 `MIN_TAIL_TOKENS` 时退化成“全部摘要”，
 * 这是默认 256k 预算下的常见路径。
 */
function tailStartIndex(
  pending: readonly SequencedContextMessage[],
  activeMessageId: string | undefined,
  tailBudget: number,
): number {
  if (activeMessageId !== undefined) {
    const activeIndex = pending.findIndex((entry) => entry.message.id === activeMessageId);
    if (activeIndex >= 0) return activeIndex;
  }
  if (tailBudget < MIN_TAIL_TOKENS) return pending.length;
  let used = 0;
  let index = pending.length;
  while (index > 0) {
    const entry = pending[index - 1];
    if (entry === undefined) break;
    const tokens = estimateMessageTokens(entry.message);
    if (used + tokens > tailBudget) break;
    used += tokens;
    index -= 1;
  }
  return index;
}

/**
 * 从新到旧选择用户消息，总预算内保持原始时间顺序。
 *
 * 只存条目 id，不复制正文，因此不再截断单条消息；放不下的消息整条跳过，摘要仍承载它。
 * 只从已摘要区间挑选，避免同一条消息既被摘要又被尾段重复投影。
 */
function selectRetainedUserItemIds(
  messages: readonly SequencedContextMessage[],
  throughSeq: number,
  retainedUserTokens: number,
): string[] {
  const retained: string[] = [];
  let remaining = retainedUserTokens;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const entry = messages[index];
    if (entry === undefined || entry.lastSeq > throughSeq) continue;
    if (entry.message.role !== "user") continue;
    const tokens = estimateMessageTokens(entry.message);
    if (tokens > remaining) continue;
    retained.push(entry.message.id);
    remaining -= tokens;
  }
  return retained.reverse();
}
