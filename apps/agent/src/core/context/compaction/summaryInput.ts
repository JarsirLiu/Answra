/** 把待摘要消息按 token 预算裁成摘要输入：从最新消息向前取连续块，最旧部分计入省略。 */
import type { ContextMessage } from "../../transcript/contextMessage";
import { estimateTextTokens, truncateTextToTokenBudget } from "../tokenEstimate";
import { renderMessageForSummary } from "./transcript";

const SEPARATOR = "\n\n";
const TRUNCATION_MARKER = "\n\n[摘要输入因长度限制已截断]";

export interface SummaryInputPlan {
  /** 已按预算裁剪、可直接放进摘要 prompt 的正文。 */
  transcript: string;
  /** 实际进入摘要输入的消息数（从最新向前连续）。 */
  includedMessages: number;
  /** 因预算未进入摘要输入的更旧消息数。 */
  omittedMessages: number;
  /** 最新消息本身超预算，正文被截断。 */
  truncatedNewest: boolean;
}

/**
 * 从新到旧选择能放进 `transcriptTokens` 的连续消息块；
 * 最新一块本身超预算时截断它，而不是让整个摘要请求超限。
 */
export function planSummaryInput({
  messages,
  prunedToolCallIds,
  transcriptTokens,
}: {
  messages: readonly ContextMessage[];
  prunedToolCallIds: ReadonlySet<string>;
  transcriptTokens: number;
}): SummaryInputPlan {
  if (messages.length === 0) {
    return {
      transcript: "",
      includedMessages: 0,
      omittedMessages: 0,
      truncatedNewest: false,
    };
  }
  const blocks = messages.map((message) => renderMessageForSummary(message, prunedToolCallIds));
  const budget = Math.max(1, transcriptTokens);
  const newestIndex = blocks.length - 1;
  const newestTokens = estimateTextTokens(blocks[newestIndex] ?? "");
  if (newestTokens > budget) {
    const markerTokens = estimateTextTokens(TRUNCATION_MARKER);
    const contentBudget = Math.max(1, budget - markerTokens);
    return {
      transcript: `${truncateTextToTokenBudget(blocks[newestIndex] ?? "", contentBudget).trimEnd()}${TRUNCATION_MARKER}`,
      includedMessages: 1,
      omittedMessages: messages.length - 1,
      truncatedNewest: true,
    };
  }

  const selected: string[] = [];
  let remaining = budget;
  for (let index = newestIndex; index >= 0; index -= 1) {
    const block = blocks[index] ?? "";
    const separatorTokens = selected.length === 0 ? 0 : estimateTextTokens(SEPARATOR);
    const tokens = estimateTextTokens(block) + separatorTokens;
    if (tokens > remaining) break;
    selected.push(block);
    remaining -= tokens;
  }
  return {
    transcript: selected.reverse().join(SEPARATOR),
    includedMessages: selected.length,
    omittedMessages: messages.length - selected.length,
    truncatedNewest: false,
  };
}
