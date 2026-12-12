/**
 * 朗读投影：把 live 正文增量投影为 `TtsSpeakIntent`，并管理打断代际。
 *
 * 不再按某个领域 hardcode：任何策略为 `speakReplies` 的表面都能朗读；
 * 切句、合成与凭证仍归桌面宿主与 @answra/tts。
 */
import type { TtsSpeakIntent } from "@answra/shared";
import type { LiveFrame, TurnOutcome } from "@answra/shared/schema";
import type { VoiceSurface } from "./contracts";
import { voicePolicyFor } from "./policy";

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
 * 桌面收到 `aborted` 直接停掉该消息的合成与已排队音频。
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

export interface SpeechProjectorOptions {
  /** 领域解析：未登记的表面不朗读。 */
  resolveSurface: (conversationId: string) => VoiceSurface | undefined;
  /** 打断代际来源：VoiceSession 在每次打断后递增。 */
  noteBargeEpoch: (conversationId: string) => number;
  emit: (intent: TtsSpeakIntent) => void;
}

interface OpenStream {
  sequence: number;
  /** 被中止时的代际；迟到的增量不再补读。 */
  mutedAtEpoch?: number;
}

/**
 * 朗读投影的唯一状态所有者：会话 + 消息 → 序号与静音状态。
 * host 不再自己维护 ttsSequences/mutedSpeech，也不再按角色判断能否朗读。
 */
export class SpeechProjector {
  private readonly resolveSurface: SpeechProjectorOptions["resolveSurface"];
  private readonly noteBargeEpoch: SpeechProjectorOptions["noteBargeEpoch"];
  private readonly emit: SpeechProjectorOptions["emit"];
  private readonly streams = new Map<string, Map<string, OpenStream>>();

  constructor(options: SpeechProjectorOptions) {
    this.resolveSurface = options.resolveSurface;
    this.noteBargeEpoch = options.noteBargeEpoch;
    this.emit = options.emit;
  }

  onLiveFrame(frame: LiveFrame): void {
    if (frame.event.type !== "text-delta") return;
    const surface = this.resolveSurface(frame.sessionId);
    if (surface === undefined || !voicePolicyFor(surface).speakReplies) return;
    let byMessage = this.streams.get(frame.sessionId);
    if (byMessage === undefined) {
      byMessage = new Map();
      this.streams.set(frame.sessionId, byMessage);
    }
    let stream = byMessage.get(frame.messageId);
    if (stream === undefined) {
      stream = { sequence: 0 };
      byMessage.set(frame.messageId, stream);
    }
    if (stream.mutedAtEpoch !== undefined) return;
    const sequence = stream.sequence;
    stream.sequence += 1;
    this.emit(rehearsalSpeechDelta(frame.sessionId, frame.messageId, sequence, frame.event.delta));
  }

  /** 回复首帧：由宿主在 startReply 前调用，登记一条新的朗读流。 */
  open(conversationId: string, messageId: string): void {
    const surface = this.resolveSurface(conversationId);
    if (surface === undefined || !voicePolicyFor(surface).speakReplies) return;
    let byMessage = this.streams.get(conversationId);
    if (byMessage === undefined) {
      byMessage = new Map();
      this.streams.set(conversationId, byMessage);
    }
    byMessage.set(messageId, { sequence: 0 });
  }

  onAssistantReply(conversationId: string, messageId: string): void {
    const stream = this.streams.get(conversationId)?.get(messageId);
    if (stream === undefined || stream.mutedAtEpoch !== undefined) return;
    this.streams.get(conversationId)?.delete(messageId);
    this.emit(rehearsalSpeechFinal(conversationId, messageId, stream.sequence));
  }

  onTurnFinished(conversationId: string, outcome: TurnOutcome): void {
    const byMessage = this.streams.get(conversationId);
    if (byMessage === undefined) return;
    for (const [messageId, stream] of byMessage) {
      if (stream.mutedAtEpoch !== undefined) continue;
      this.emit(rehearsalSpeechClose(conversationId, messageId, stream.sequence, outcome));
    }
    this.streams.delete(conversationId);
  }

  /** 开口打断：先记代际、停所有未关闭朗读，再让领域取消回复。 */
  abort(conversationId: string): void {
    const epoch = this.noteBargeEpoch(conversationId);
    const byMessage = this.streams.get(conversationId);
    if (byMessage === undefined) return;
    for (const [messageId, stream] of byMessage) {
      stream.mutedAtEpoch = epoch;
      this.emit(rehearsalSpeechAbort(conversationId, messageId, stream.sequence));
    }
    // 保留静音标记到 Turn 收口：迟到的 text-delta 用同一 messageId，必须继续丢弃。
  }

  clear(conversationId: string): void {
    this.streams.delete(conversationId);
  }
}
