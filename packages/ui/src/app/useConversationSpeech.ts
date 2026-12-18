/**
 * 会话正文 → 气泡事实的投影。
 *
 * 只有本轮真正流式过的 assistant 消息才会产生气泡：流式时发布增量，收口时补一次
 * `final`。回放历史或切换会话不会冒出一段旧回复。领域不认识气泡本身。
 *
 * 多步回复只取最后一段文本 part（见 `latestTextFromConversationParts`），
 * 工具调用与前面步骤的过渡回复不会累积进气泡。
 */
import { useEffect, useRef } from "react";
import { publishSpeech } from "../session/speechFacts";
import { latestTextFromConversationParts } from "./conversationParts";
import type { ConversationView } from "./conversationView";

export function useConversationSpeech(
  actorId: string,
  view: ConversationView,
  replyError: string | undefined,
): void {
  const streamedMessageIdRef = useRef<string | undefined>(undefined);
  const finalizedMessageIdRef = useRef<string | undefined>(undefined);

  // 流式正文每次变化发布一次；合并与节流在组合根。
  useEffect(() => {
    const active = view.activeMessageId
      ? view.messages.find((message) => message.id === view.activeMessageId)
      : undefined;
    if (active?.role !== "assistant") return;
    const text = latestReplyText(active);
    if (text.length === 0) return;
    streamedMessageIdRef.current = active.id;
    publishSpeech({ actorId, text, tone: "reply", final: false });
  }, [actorId, view.activeMessageId, view.messages]);

  // 收口补一次 final：最后一段文本可能仍压在该 actor 的节流窗口里。
  useEffect(() => {
    const last = lastAssistantMessage(view.messages);
    // 只收口本轮流式过的消息，历史回放与切换会话不触发。
    if (last === undefined || last.id !== streamedMessageIdRef.current) return;
    if (last.status === "streaming" || last.text.length === 0) return;
    if (finalizedMessageIdRef.current === last.id) return;
    const text = latestReplyText(last);
    if (text.length === 0) return;
    finalizedMessageIdRef.current = last.id;
    publishSpeech({ actorId, text, tone: "reply", final: true });
  }, [actorId, view.messages]);

  useEffect(() => {
    if (!replyError) return;
    publishSpeech({ actorId, text: replyError, tone: "error", final: true });
  }, [actorId, replyError]);
}

function latestReplyText(message: ConversationView["messages"][number]): string {
  if (message.parts && message.parts.length > 0) {
    return latestTextFromConversationParts(message.parts);
  }
  return message.text;
}

function lastAssistantMessage(
  messages: ConversationView["messages"],
): ConversationView["messages"][number] | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "assistant") return message;
  }
  return undefined;
}
