/**
 * 演练朗读意图投影：只把 assistant 正文增量转成 `TtsSpeakIntent`。
 *
 * 不切句、不做 Markdown 净化、不判断 provider；那些属于 `@answra/tts` 与桌面宿主。
 * `sequence` 由宿主按会话 + 消息分配，`final` 只关流、不携带文本。
 * 收口语义分两种：正常完成才 flush 尾巴，Turn 中止/失败必须丢弃缓冲。
 */
import type { TtsSpeakIntent } from "@answra/shared";
import type { TurnOutcome } from "@answra/shared/schema";

/** 一条正文增量；同一 messageId 内 sequence 必须递增。 */
export function rehearsalSpeechDelta(
  conversationId: string,
  messageId: string,
  sequence: number,
  delta: string,
): TtsSpeakIntent {
  return { conversationId, messageId, sequence, delta, final: false };
}

/** 正文收口：空 delta 关闭宿主侧增量通道，让 chunker 用 flush 吐出尾部。 */
export function rehearsalSpeechFinal(
  conversationId: string,
  messageId: string,
  sequence: number,
): TtsSpeakIntent {
  return { conversationId, messageId, sequence, delta: "", final: true };
}

/**
 * Turn 中止或失败的收口：关流但绝不朗读尾巴。
 *
 * 正常 final 会让宿主 chunker flush 出被打断那半句的剩余文本；被打断的回复
 * 不该继续读。桌面收到 `aborted` 直接停掉该消息的合成与已排队音频。
 */
export function rehearsalSpeechAbort(
  conversationId: string,
  messageId: string,
  sequence: number,
): TtsSpeakIntent {
  return { conversationId, messageId, sequence, delta: "", final: true, aborted: true };
}

/** Turn 收口时按结果二选一：只有 `completed` 允许朗读缓冲尾巴。 */
export function rehearsalSpeechClose(
  conversationId: string,
  messageId: string,
  sequence: number,
  outcome: TurnOutcome,
): TtsSpeakIntent {
  return outcome === "completed"
    ? rehearsalSpeechFinal(conversationId, messageId, sequence)
    : rehearsalSpeechAbort(conversationId, messageId, sequence);
}
