/** 压缩后仍超过预算时，按工具结果 → 完整回合 → 交换单元 → 文本载荷逐级降级；不发送静默截断的请求。 */
import type { ModelMessage } from "ai";
import type { ContextUsageAnchor } from "../transcript/contextState";
import {
  ContextLimitExceededError,
  type ContextModelRequest,
  type ResolvedContextBudget,
} from "./budget";
import { isCurrentTimeReminderMessage } from "./currentTime";
import { PRUNED_TOOL_RESULT_TEXT } from "./pruning/clearedResult";
import {
  estimateContextRequestTokensWithAnchor,
  estimateTextTokens,
  truncateTextToTokenBudget,
} from "./tokenEstimate";

const TRUNCATION_MARKER = "\n\n[内容因上下文上限被截断]";
/** 丢弃或截断发生后追加到 system 末尾；用 system 而不是 synthetic user，避免角色约束冲突。 */
const CONTEXT_TRUNCATION_NOTICE =
  "\n\n[上下文超限：已省略或截断较早内容；勿重复写文件、命令等有副作用操作。]";

export function trimContextRequest(
  request: ContextModelRequest,
  budget: ResolvedContextBudget,
  options: {
    targetTokens?: number;
    preserveLeadingMessages?: number;
    usageAnchor?: ContextUsageAnchor;
    /** 是否允许清空工具结果文本；关闭清理时直接进入删消息与截断，默认开启。 */
    clearToolResults?: boolean;
  } = {},
): ContextModelRequest {
  const targetTokens = options.targetTokens ?? budget.inputLimit;
  const preserved = Math.max(
    0,
    Math.min(options.preserveLeadingMessages ?? 0, request.messages.length),
  );
  const estimateTokens = (messages: readonly ModelMessage[], system = request.system) =>
    estimateContextRequestTokensWithAnchor(
      { ...request, system, messages: [...messages] },
      options.usageAnchor,
    );

  // 已经符合目标时不降级，也就不需要为提示预留空间。
  if (estimateTokens(request.messages) < targetTokens) return request;

  // 一旦发生降级就要追加提示；先把提示本身从目标里扣掉，避免“降级后又因提示超限”。
  const effectiveTarget = Math.max(1, targetTokens - estimateTextTokens(CONTEXT_TRUNCATION_NOTICE));

  let messages = request.messages;
  let changed = false;

  // 1. 工具结果的文本最可恢复：先替换成占位符，消息骨架与 tool-call 配对保持不变。
  if (options.clearToolResults !== false) {
    while (estimateTokens(messages) >= effectiveTarget) {
      const cleared = clearLargestToolResultText(messages);
      if (!cleared) break;
      messages = cleared;
      changed = true;
    }
  }

  // 2. 再丢完整旧回合：当前回合之前的所有内容都可以整体丢弃。
  while (estimateTokens(messages) >= effectiveTarget) {
    const trimmed = dropOldestTurn(messages.slice(preserved));
    if (!trimmed) break;
    messages = [...messages.slice(0, preserved), ...trimmed];
    changed = true;
  }

  // 3. 当前回合按交换单元丢弃：assistant 消息与其 tool 结果必须同进同出。
  while (estimateTokens(messages) >= effectiveTarget) {
    const trimmed = dropOldestExchange(messages, preserved);
    if (!trimmed) break;
    messages = trimmed;
    changed = true;
  }

  // 4. 仍然超限：按 token 从大到小截断文本载荷，保留消息骨架与调用配对。
  while (estimateTokens(messages) >= effectiveTarget) {
    const next = truncateLargestText(messages);
    if (!next) break;
    messages = next;
    changed = true;
  }

  const system = changed ? `${request.system}${CONTEXT_TRUNCATION_NOTICE}` : request.system;
  const estimatedTokens = estimateTokens(messages, system);
  if (estimatedTokens >= budget.inputLimit) {
    throw new ContextLimitExceededError({
      estimatedTokens,
      inputLimit: budget.inputLimit,
    });
  }
  return changed ? { ...request, system, messages } : request;
}

/**
 * 丢弃第一轮到下一轮真实 user 消息之间的全部消息，包括 assistant 和 tool pair。
 * 只剩当前这一轮时返回 undefined，交给交换单元降级继续处理。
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

/**
 * 丢弃当前回合最早的交换单元：一条 assistant 消息加上紧随其后的全部 tool 结果。
 * 只剩起始 user 消息时返回 undefined；起始 user 消息本身不在这里丢弃。
 */
function dropOldestExchange(
  messages: readonly ModelMessage[],
  preserved: number,
): ModelMessage[] | undefined {
  const turnStart = messages.findIndex(
    (message, index) => index >= preserved && isUserTurnStart(message),
  );
  if (turnStart < 0) return undefined;
  const exchangeStart = turnStart + 1;
  const first = messages[exchangeStart];
  if (first === undefined) return undefined;
  let exchangeEnd = exchangeStart + 1;
  while (messages[exchangeEnd]?.role === "tool") exchangeEnd += 1;
  return [...messages.slice(0, exchangeStart), ...messages.slice(exchangeEnd)];
}

/** 把剩余工具结果里最大的文本载荷换成清理占位符；无工具结果可清时返回 undefined。 */
function clearLargestToolResultText(messages: readonly ModelMessage[]): ModelMessage[] | undefined {
  const placeholderTokens = estimateTextTokens(PRUNED_TOOL_RESULT_TEXT);
  let largest: { messageIndex: number; partIndex: number; tokens: number } | undefined;
  for (const [messageIndex, message] of messages.entries()) {
    if (typeof message.content === "string") continue;
    for (const [partIndex, part] of message.content.entries()) {
      const text = toolResultText(part);
      if (text === undefined) continue;
      const tokens = estimateTextTokens(text);
      if (tokens <= placeholderTokens) continue;
      if (largest === undefined || tokens > largest.tokens) {
        largest = { messageIndex, partIndex, tokens };
      }
    }
  }
  if (largest === undefined) return undefined;
  return replaceText(messages, largest.messageIndex, largest.partIndex, PRUNED_TOOL_RESULT_TEXT);
}

/** 把剩余消息里最大的可截断文本砍半；没有可截断载荷时返回 undefined。 */
function truncateLargestText(messages: readonly ModelMessage[]): ModelMessage[] | undefined {
  const markerTokens = estimateTextTokens(TRUNCATION_MARKER);
  let largest:
    | { messageIndex: number; partIndex?: number; text: string; tokens: number }
    | undefined;
  for (const [messageIndex, message] of messages.entries()) {
    if (typeof message.content === "string") {
      const tokens = estimateTextTokens(message.content);
      if (largest === undefined || tokens > largest.tokens) {
        largest = { messageIndex, text: message.content, tokens };
      }
      continue;
    }
    for (const [partIndex, part] of message.content.entries()) {
      const text = truncatableText(part);
      if (text === undefined) continue;
      const tokens = estimateTextTokens(text);
      if (largest === undefined || tokens > largest.tokens) {
        largest = { messageIndex, partIndex, text, tokens };
      }
    }
  }
  // 只剩截断标记本身时不再继续，避免无限循环。
  if (largest === undefined || largest.tokens <= markerTokens) return undefined;
  const keep = Math.max(1, Math.floor(largest.tokens / 2) - markerTokens);
  const truncated = `${truncateTextToTokenBudget(largest.text, keep).trimEnd()}${TRUNCATION_MARKER}`;
  return replaceText(messages, largest.messageIndex, largest.partIndex, truncated);
}

function replaceText(
  messages: readonly ModelMessage[],
  messageIndex: number,
  partIndex: number | undefined,
  text: string,
): ModelMessage[] {
  const message = messages[messageIndex];
  if (message === undefined) return [...messages];
  const next = [...messages];
  // AI SDK 的 ModelMessage 是按 role 判别的联合；只替换一个文本字段后 spread 会丢失收窄，
  // 但消息形状与 role 都没变，这里的断言不改变运行时结构。
  if (typeof message.content === "string") {
    next[messageIndex] = { ...message, content: text } as ModelMessage;
    return next;
  }
  if (partIndex === undefined) return next;
  const content = message.content.map((part, index) =>
    index === partIndex ? replacePartText(part, text) : part,
  );
  next[messageIndex] = { ...message, content } as ModelMessage;
  return next;
}

type ContentPart = Exclude<ModelMessage["content"], string>[number];

/** 只截断纯文本与工具结果的文本载荷；tool-call 输入是 JSON，截断会破坏 schema。 */
function truncatableText(part: ContentPart): string | undefined {
  if (part.type === "text") return part.text;
  return toolResultText(part);
}

function toolResultText(part: ContentPart): string | undefined {
  if (part.type !== "tool-result") return undefined;
  return part.output.type === "text" || part.output.type === "error-text"
    ? part.output.value
    : undefined;
}

function replacePartText(part: ContentPart, text: string): ContentPart {
  switch (part.type) {
    case "text":
      return { ...part, text };
    case "tool-result":
      if (part.output.type === "text" || part.output.type === "error-text") {
        return { ...part, output: { ...part.output, value: text } };
      }
      return part;
    default:
      return part;
  }
}

function isUserTurnStart(message: ModelMessage): boolean {
  return message.role === "user" && !isCurrentTimeReminderMessage(message);
}
