/**
 * 模型上下文的 transcript 视图：形状与客户端视图一致，但工具 part 额外保留执行器预算过的模型可见文本。
 *
 * `modelContent` 只属于 Agent：它来自条目 payload，供投影、token 估算与摘要使用；
 * 客户端的 `ConversationMessage` 与 durable 帧都不携带它，视图与模型上下文因此不再互相绑架。
 */
import type { ConversationMessage, ConversationMessagePart } from "@answra/shared";
import type { SequencedSessionMessage, SessionItem } from "@answra/shared/schema";

type ClientToolPart = Extract<ConversationMessagePart, { kind: "tool" }>;

export type ContextToolPart = ClientToolPart & { modelContent?: string };

export type ContextMessagePart =
  | Exclude<ConversationMessagePart, { kind: "tool" }>
  | ContextToolPart;

export interface ContextMessage extends Omit<ConversationMessage, "parts"> {
  parts?: ContextMessagePart[];
}

/** 折出的消息及其条目区间；区间供上下文按 `seq` 切分。 */
export interface SequencedContextMessage {
  message: ContextMessage;
  firstSeq: number;
  lastSeq: number;
}

/**
 * 把条目里保存的模型可见文本挂回折叠出的消息。
 * 折叠本身不认识 `modelContent`；只有这里把条目事实补进模型侧视图，缺省时保持原样。
 */
export function attachModelContent(
  messages: readonly SequencedSessionMessage[],
  items: readonly SessionItem[],
): SequencedContextMessage[] {
  const byToolCallId = new Map<string, string>();
  for (const item of items) {
    if (item.payload.kind !== "tool-result" || item.payload.modelContent === undefined) continue;
    byToolCallId.set(item.payload.toolCallId, item.payload.modelContent);
  }
  if (byToolCallId.size === 0) return [...messages];

  return messages.map((entry) => {
    const parts = entry.message.parts;
    if (parts === undefined) return entry;
    let changed = false;
    const next = parts.map((part): ContextMessagePart => {
      if (part.kind !== "tool") return part;
      const modelContent = byToolCallId.get(part.toolCallId);
      if (modelContent === undefined) return part;
      changed = true;
      return { ...part, modelContent };
    });
    return changed ? { ...entry, message: { ...entry.message, parts: next } } : entry;
  });
}
