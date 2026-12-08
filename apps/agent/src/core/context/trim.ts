/** 压缩后仍超过输入硬上限时，按完整轮次做确定性裁剪；不发送静默截断的请求。 */
import type { ModelMessage } from "ai";
import type { ContextUsageAnchor } from "../transcript/contextState";
import {
  ContextLimitExceededError,
  type ContextModelRequest,
  type ResolvedContextBudget,
} from "./budget";
import { isCurrentTimeReminderMessage } from "./currentTime";
import { estimateContextRequestTokensWithAnchor } from "./tokenEstimate";

export function trimContextRequest(
  request: ContextModelRequest,
  budget: ResolvedContextBudget,
  options: {
    targetTokens?: number;
    preserveLeadingMessages?: number;
    usageAnchor?: ContextUsageAnchor;
  } = {},
): ContextModelRequest {
  const targetTokens = options.targetTokens ?? budget.inputLimit;
  const preserved = Math.max(
    0,
    Math.min(options.preserveLeadingMessages ?? 0, request.messages.length),
  );
  const prefix = request.messages.slice(0, preserved);
  const estimateTokens = (messages: readonly ModelMessage[]) =>
    estimateContextRequestTokensWithAnchor(
      { ...request, messages: [...messages] },
      options.usageAnchor,
    );
  let messages = request.messages;
  while (estimateTokens(messages) >= targetTokens) {
    const trimmed = dropOldestTurn(messages.slice(preserved));
    if (!trimmed) break;
    messages = [...prefix, ...trimmed];
  }
  const estimatedTokens = estimateTokens(messages);
  if (estimatedTokens >= budget.inputLimit) {
    throw new ContextLimitExceededError({
      estimatedTokens,
      inputLimit: budget.inputLimit,
    });
  }
  return messages === request.messages ? request : { ...request, messages };
}

/**
 * 丢弃第一轮到下一轮真实 user 消息之间的全部消息，包括 assistant 和 tool pair。
 * 只剩当前这一轮时返回 undefined，避免删掉当前请求。
 *
 * 当前时间提醒是追加的 synthetic user 消息，不是回合起点；把它当边界会把整个当前回合删光，
 * 让模型收到一个只剩时间提醒的请求。
 */
function dropOldestTurn(messages: readonly ModelMessage[]): ModelMessage[] | undefined {
  const firstUser = messages.findIndex(isUserTurnStart);
  if (firstUser < 0) return undefined;
  const nextUser = messages.findIndex(
    (message, index) => index > firstUser && isUserTurnStart(message),
  );
  if (nextUser < 0) return undefined;
  return messages.slice(nextUser);
}

function isUserTurnStart(message: ModelMessage): boolean {
  return message.role === "user" && !isCurrentTimeReminderMessage(message);
}
