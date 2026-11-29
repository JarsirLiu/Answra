/**
 * 演练朗读意图投影：只把 assistant 正文增量转成 `TtsSpeakIntent`。
 *
 * 不切句、不做 Markdown 净化、不判断 provider；那些属于 `@answra/tts` 与桌面宿主。
 * `sequence` 由宿主按会话 + 消息分配，`final` 只关流、不携带文本。
 */
import type { TtsSpeakIntent } from "@answra/shared";

/** 一条正文增量；同一 messageId 内 sequence 必须递增。 */
export function rehearsalSpeechDelta(
  conversationId: string,
  messageId: string,
  sequence: number,
  delta: string,
): TtsSpeakIntent {
  return { conversationId, messageId, sequence, delta, final: false };
}

/** 正文收口或中止：空 delta 关闭宿主侧增量通道，让 chunker 用 flush 吐出尾部。 */
export function rehearsalSpeechFinal(
  conversationId: string,
  messageId: string,
  sequence: number,
): TtsSpeakIntent {
  return { conversationId, messageId, sequence, delta: "", final: true };
}
