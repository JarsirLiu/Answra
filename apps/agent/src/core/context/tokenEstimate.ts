/** 上下文预算的保守 token 估算；不调用模型，也不依赖 provider 分词器。 */

import type { ConversationMessage } from "@answra/shared";
import type { ModelMessage, ToolResultPart, ToolSet } from "ai";
import type { ContextUsageAnchor } from "../transcript/contextState";
import { boundedToolOutputText } from "../transcript/toolOutputText";
import type { ContextModelRequest } from "./budget";

const ASCII_CHARS_PER_TOKEN = 4;
const IMAGE_TOKEN_ESTIMATE = 2_000;
const FILE_TOKEN_ESTIMATE = 2_000;

/** 估算一段文本的 token 数；CJK 字符按 1 token、其余按 4 字符/token 保守折算。 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  for (const char of text) {
    if (isCjk(char.codePointAt(0) ?? 0)) cjkCount += 1;
  }
  return cjkCount + Math.ceil((text.length - cjkCount) / ASCII_CHARS_PER_TOKEN);
}

/** 按同一保守口径截断文本到 token 预算；可能切在 ASCII 分组中间，误差不超过 1 token。 */
export function truncateTextToTokenBudget(text: string, maxTokens: number): string {
  if (maxTokens <= 0) return "";
  if (estimateTextTokens(text) <= maxTokens) return text;
  let tokens = 0;
  let asciiChars = 0;
  let end = 0;
  let completeEnd = 0;
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (isCjk(codePoint)) {
      if (tokens + 1 > maxTokens) break;
      tokens += 1;
      asciiChars = 0;
      end += char.length;
      completeEnd = end;
    } else {
      asciiChars += 1;
      end += char.length;
      if (asciiChars === ASCII_CHARS_PER_TOKEN) {
        if (tokens + 1 > maxTokens) break;
        tokens += 1;
        asciiChars = 0;
        completeEnd = end;
      }
    }
  }
  return text.slice(0, completeEnd);
}

/** 估算单条 transcript 消息进入模型后的 token 数；有 parts 时不再重复计算 text。 */
export function estimateMessageTokens(message: ConversationMessage): number {
  let tokens = message.images.length * IMAGE_TOKEN_ESTIMATE;
  if (message.parts && message.parts.length > 0) {
    for (const part of message.parts) {
      if (part.kind === "tool") {
        if (part.input !== undefined) {
          tokens += estimateTextTokens(part.toolName);
          tokens += estimateTextTokens(stringifyValue(part.input));
          tokens += estimateToolResultTokens(part);
        }
        continue;
      }
      tokens += estimateTextTokens(part.text);
    }
    return tokens;
  }
  return tokens + estimateTextTokens(message.text);
}

/** 最终模型请求的估算结果；`measuredTokens` 标识本次是否以 provider 实报为基数。 */
export interface ContextTokenEstimate {
  /** 用于阈值判断的 token 数。 */
  tokens: number;
  /** provider 实报基数；锚点前缀失效或缺失时缺省。 */
  measuredTokens?: number;
}

/** 估算最终模型请求；system 与 tools 只在这里计入一次，不再加固定开销。 */
export function estimateContextRequestTokens(request: ContextModelRequest): number {
  return estimateRequestPrefixTokens(request, request.messages.length);
}

/**
 * 用 usage 锚点估算当前请求：锚点覆盖的前缀（system、tools 与前 N 条消息）与当时一致时，
 * 以 provider 实报为基数只补增量；前缀失效时回退到「原始估算 + 固定偏移」。
 *
 * 固定偏移来自锚点实报与同一请求估算的差值，主要承载 system/tools 的协议开销；
 * 它是加法而不是乘法，不会随 transcript 规模放大。
 */
export function resolveContextTokenEstimate(
  request: ContextModelRequest,
  anchor: ContextUsageAnchor | undefined,
): ContextTokenEstimate {
  if (anchor === undefined) return { tokens: estimateContextRequestTokens(request) };
  const anchoredTokens = anchoredRequestTokens(request, anchor);
  if (anchoredTokens === undefined) {
    return { tokens: estimateContextRequestTokens(request) + anchorOffsetTokens(anchor) };
  }
  return { tokens: anchoredTokens, measuredTokens: anchor.inputTokens };
}

/** 锚点可复用时的阈值估算；语义见 `resolveContextTokenEstimate`。 */
export function estimateContextRequestTokensWithAnchor(
  request: ContextModelRequest,
  anchor: ContextUsageAnchor | undefined,
): number {
  return resolveContextTokenEstimate(request, anchor).tokens;
}

function anchoredRequestTokens(
  request: ContextModelRequest,
  anchor: ContextUsageAnchor,
): number | undefined {
  if (anchor.inputTokens <= 0 || anchor.estimatedTokens <= 0) return undefined;
  const coveredMessages = anchor.coveredMessages;
  if (!Number.isInteger(coveredMessages) || coveredMessages < 0) return undefined;
  if (request.messages.length < coveredMessages) return undefined;
  if (estimateRequestPrefixTokens(request, coveredMessages) !== anchor.estimatedTokens) {
    return undefined;
  }
  const tailTokens = request.messages
    .slice(coveredMessages)
    .reduce((total, message) => total + estimateModelMessageTokens(message), 0);
  return anchor.inputTokens + tailTokens;
}

/** 锚点实报与估算的固定差值；锚点数值无效时按 0 处理。 */
function anchorOffsetTokens(anchor: ContextUsageAnchor): number {
  if (anchor.inputTokens <= 0 || anchor.estimatedTokens <= 0) return 0;
  return Math.max(0, anchor.inputTokens - anchor.estimatedTokens);
}

function estimateRequestPrefixTokens(request: ContextModelRequest, messageCount: number): number {
  const messagesTokens = request.messages
    .slice(0, messageCount)
    .reduce((total, message) => total + estimateModelMessageTokens(message), 0);
  return (
    estimateTextTokens(request.system) +
    messagesTokens +
    (request.tools ? estimateToolsTokens(request.tools) : 0)
  );
}

function estimateModelMessageTokens(message: ModelMessage): number {
  if (typeof message.content === "string") return estimateTextTokens(message.content);
  return message.content.reduce((total, part) => total + estimateModelPartTokens(part), 0);
}

function estimateModelPartTokens(part: Exclude<ModelMessage["content"], string>[number]): number {
  switch (part.type) {
    case "text":
      return estimateTextTokens(part.text);
    case "image":
      return IMAGE_TOKEN_ESTIMATE;
    case "file":
      return (
        FILE_TOKEN_ESTIMATE +
        estimateTextTokens(part.filename ?? "") +
        estimateTextTokens(part.mediaType)
      );
    case "reasoning":
      return estimateTextTokens(part.text);
    case "tool-call":
      return estimateTextTokens(part.toolName) + estimateTextTokens(stringifyValue(part.input));
    case "tool-result":
      return estimateTextTokens(part.toolName) + estimateToolResultOutputTokens(part.output);
    case "tool-approval-request":
      return (
        estimateTextTokens(part.approvalId) +
        estimateTextTokens(stringifyValue(part.inputSchemaInput))
      );
    case "tool-approval-response":
      return estimateTextTokens(part.approvalId) + estimateTextTokens(part.reason ?? "");
  }
}

function estimateToolsTokens(tools: ToolSet): number {
  let total = 0;
  for (const [name, tool] of Object.entries(tools)) {
    total += estimateTextTokens(name);
    total += estimateTextTokens(tool.title ?? "");
    total += estimateTextTokens(tool.description ?? "");
    total += estimateTextTokens(stringifyValue(tool.inputSchema));
    total += estimateTextTokens(stringifyValue(tool.inputExamples));
  }
  return total;
}

function estimateToolResultTokens(
  part: Extract<NonNullable<ConversationMessage["parts"]>[number], { kind: "tool" }>,
): number {
  switch (part.state) {
    case "completed":
      return estimateTextTokens(
        part.modelContent ?? (part.output === undefined ? "" : boundedToolOutputText(part.output)),
      );
    case "failed":
      if (part.modelContent !== undefined) return estimateTextTokens(part.modelContent);
      return estimateTextTokens(
        part.output === undefined
          ? (part.errorText ?? "工具执行失败。")
          : boundedToolOutputText(part.output),
      );
    case "denied":
      return estimateTextTokens("工具调用被拒绝，没有返回结果。");
    case "interrupted":
      return estimateTextTokens("工具执行被中断，没有返回结果。");
    default:
      return estimateTextTokens("工具调用未完成，没有返回结果。");
  }
}

function estimateToolResultOutputTokens(output: ToolResultPart["output"]): number {
  switch (output.type) {
    case "text":
    case "error-text":
      return estimateTextTokens(output.value);
    case "json":
    case "error-json":
      return estimateTextTokens(stringifyValue(output.value));
    case "execution-denied":
      return estimateTextTokens(output.reason ?? "");
    case "content":
      return output.value.reduce((total, part) => {
        switch (part.type) {
          case "text":
            return total + estimateTextTokens(part.text);
          case "media":
          case "file-data":
          case "image-data":
            return total + FILE_TOKEN_ESTIMATE + estimateTextTokens(part.mediaType);
          case "file-url":
            return total + estimateTextTokens(part.url) + estimateTextTokens(part.mediaType ?? "");
          case "image-url":
            return total + estimateTextTokens(part.url);
          case "file-id":
          case "image-file-id":
            return total + estimateTextTokens(stringifyValue(part.fileId));
          case "custom":
            return total;
          default:
            return total;
        }
      }, 0);
  }
}

function isCjk(codePoint: number): boolean {
  return (
    (codePoint >= 0x3040 && codePoint <= 0x30ff) ||
    (codePoint >= 0x3400 && codePoint <= 0x4dbf) ||
    (codePoint >= 0x4e00 && codePoint <= 0x9fff) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7af) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff)
  );
}

function stringifyValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}
