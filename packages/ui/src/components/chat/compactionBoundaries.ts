/** 把压缩边界按 throughMessageId 锚定到对话消息之后；仅负责展示顺序。 */
import type { ContextCompactionBoundary } from "@answra/shared";
import type { ConversationViewMessage } from "./conversationMessage";

export type ChatTimelineItem =
  | { readonly kind: "message"; readonly id: string; readonly message: ConversationViewMessage }
  | {
      readonly kind: "compaction";
      readonly id: string;
      readonly boundary: ContextCompactionBoundary;
    };

export function mergeCompactionBoundaries(
  messages: readonly ConversationViewMessage[],
  boundaries: readonly ContextCompactionBoundary[] = [],
): ChatTimelineItem[] {
  const messageIds = new Set(messages.map((message) => message.id));
  const unanchored: ContextCompactionBoundary[] = [];
  const before = new Map<string, ContextCompactionBoundary[]>();
  const after = new Map<string, ContextCompactionBoundary[]>();
  for (const boundary of boundaries) {
    if (!messageIds.has(boundary.throughMessageId)) {
      unanchored.push(boundary);
      continue;
    }
    const anchored = boundary.anchorSide === "before" ? before : after;
    const siblings = anchored.get(boundary.throughMessageId);
    if (siblings === undefined) anchored.set(boundary.throughMessageId, [boundary]);
    else siblings.push(boundary);
  }

  const items: ChatTimelineItem[] = [];
  for (const message of messages) {
    const preceding = before.get(message.id);
    if (preceding !== undefined) {
      before.delete(message.id);
      for (const boundary of preceding) items.push(compactionItem(boundary));
    }
    items.push({ kind: "message", id: message.id, message });
    const following = after.get(message.id);
    if (following !== undefined) {
      after.delete(message.id);
      for (const boundary of following) items.push(compactionItem(boundary));
    }
  }
  for (const boundary of unanchored) items.push(compactionItem(boundary));
  return items;
}

function compactionItem(boundary: ContextCompactionBoundary): ChatTimelineItem {
  return { kind: "compaction", id: boundary.id, boundary };
}
