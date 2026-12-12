/**
 * 语音能力层的中立契约：采集、VAD、ASR、轮次与会话状态。
 *
 * 这里不出现任何产品领域（interview/conversation/meeting）的策略或 prompt；
 * 领域只通过 `VoiceTarget` 端口接入。跨进程 DTO 由 worker/protocol.ts 另行投影。
 */
import type { TranscriptionErrorCode } from "@answra/shared/asr";

/** 转录错误码的权威定义在 `@answra/shared/asr`（已进入 transcript 事件契约）。 */
export type { TranscriptionErrorCode } from "@answra/shared/asr";

export type Brand<T, Name extends string> = T & { readonly __brand: Name };

export type SessionId = Brand<string, "SessionId">;
/** Stable history key shared with the existing text conversation runtime. */
export type ConversationId = Brand<string, "ConversationId">;
export type UtteranceId = Brand<string, "UtteranceId">;
export type TurnId = Brand<string, "TurnId">;
export type ReplyGeneration = Brand<number, "ReplyGeneration">;

export function sessionId(value: string): SessionId {
  return nonEmptyId(value, "sessionId") as SessionId;
}

export function conversationId(value: string): ConversationId {
  return nonEmptyId(value, "conversationId") as ConversationId;
}

export function utteranceId(value: string): UtteranceId {
  return nonEmptyId(value, "utteranceId") as UtteranceId;
}

export function turnId(value: string): TurnId {
  return nonEmptyId(value, "turnId") as TurnId;
}

export function replyGeneration(value: number): ReplyGeneration {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError("reply generation must be a non-negative safe integer");
  return value as ReplyGeneration;
}

function nonEmptyId(value: string, name: string): string {
  if (typeof value !== "string" || value.trim().length === 0)
    throw new TypeError(`${name} must not be empty`);
  return value;
}

export type AudioSource = "interviewer" | "candidate";
export type PcmSampleRate = 16_000;
/** Target frame duration is 100 ms; the final frame may be shorter. */
export const PCM_FRAME_MAX_SAMPLES = 1_600;
export const PCM_FRAME_MAX_BYTES = PCM_FRAME_MAX_SAMPLES * 2;

/** Audio time is measured in sample frames from the start of each source track. */
export interface PcmFrame {
  sessionId: SessionId;
  source: AudioSource;
  /** Zero-based sequence, increasing independently for each source. */
  sequence: number;
  /** Start position in this source track; one sample frame is one mono sample. */
  startSample: number;
  sampleRate: PcmSampleRate;
  channels: 1;
  encoding: "pcm_s16le";
  /** 1..3200 owned bytes; transport encodings such as base64 stay outside the domain. */
  pcm: Uint8Array;
}

export type SpeechActivityEvent =
  | {
      type: "speech-started";
      sessionId: SessionId;
      source: AudioSource;
      utteranceId: UtteranceId;
      atSample: number;
      confidence: number;
    }
  | {
      type: "speech-ended";
      sessionId: SessionId;
      source: AudioSource;
      utteranceId: UtteranceId;
      atSample: number;
      confidence: number;
    };

export interface VadDetector {
  process(frame: PcmFrame): readonly SpeechActivityEvent[];
  reset(): void;
}

export type SegmentBoundary = "utterance-end" | "continuation";

export interface AudioSegment {
  sessionId: SessionId;
  source: AudioSource;
  utteranceId: UtteranceId;
  chunkIndex: number;
  startSample: number;
  endSample: number;
  sampleRate: PcmSampleRate;
  channels: 1;
  encoding: "pcm_s16le";
  pcm: Uint8Array;
  boundary: SegmentBoundary;
}

export interface AudioSegmenter {
  pushFrame(frame: PcmFrame, activity: readonly SpeechActivityEvent[]): readonly AudioSegment[];
  flush(sessionId: SessionId, source: AudioSource): readonly AudioSegment[];
  reset(sessionId: SessionId, source: AudioSource): void;
}

export type TranscriptionProvider =
  | {
      inputMode: "segment";
      transcribe(segment: AudioSegment, signal: AbortSignal): Promise<readonly TranscriptEvent[]>;
    }
  | {
      inputMode: "stream";
      openSession(options: {
        sessionId: SessionId;
        source: AudioSource;
        signal: AbortSignal;
        emit: (event: TranscriptEvent) => void;
      }): Promise<StreamingTranscriptionSession>;
    };

export interface StreamingTranscriptionSession {
  pushFrame(frame: PcmFrame): Promise<void>;
  close(): Promise<void>;
}

export interface TranscriptBase {
  sessionId: SessionId;
  source: AudioSource;
  utteranceId: UtteranceId;
  chunkIndex: number;
  startSample: number;
  endSample: number;
  revision: number;
  boundary: SegmentBoundary;
}

export type TranscriptEvent =
  | (TranscriptBase & { kind: "partial"; text: string })
  | (TranscriptBase & { kind: "chunk-final"; text: string })
  | (TranscriptBase & {
      kind: "error";
      code: TranscriptionErrorCode;
      retryable: boolean;
    });

export interface TranscriptChunk {
  utteranceId: UtteranceId;
  chunkIndex: number;
  startSample: number;
  endSample: number;
  text: string;
}

export type InterviewTurnStatus = "provisional" | "committed" | "incomplete";

/** A snapshot sent to reply policy; turns are created only by the turn assembler. */
export interface InterviewerTurn {
  sessionId: SessionId;
  conversationId: ConversationId;
  turnId: TurnId;
  version: number;
  status: InterviewTurnStatus;
  chunks: readonly TranscriptChunk[];
  missingChunkIndexes: readonly number[];
}

export type InterviewTurnEvent =
  /** Emitted on reliable speech onset, before ASR text is available. */
  | {
      type: "turn-started";
      sessionId: SessionId;
      conversationId: ConversationId;
      turnId: TurnId;
      version: number;
      startedAtSample: number;
    }
  | {
      type: "turn-updated";
      turn: InterviewerTurn & { status: "provisional" };
    }
  | { type: "turn-committed"; turn: InterviewerTurn & { status: "committed" } }
  | { type: "turn-incomplete"; turn: InterviewerTurn & { status: "incomplete" } };

export type CommittedInterviewTurn = InterviewerTurn & { status: "committed" };
export type IncompleteInterviewTurn = InterviewerTurn & { status: "incomplete" };

export type InterviewSessionState = "starting" | "listening" | "stopping" | "stopped" | "failed";

/** One audio runtime is attached to a persistent conversation history. */
export interface InterviewSession {
  sessionId: SessionId;
  conversationId: ConversationId;
  state: InterviewSessionState;
}

/** Audio and asynchronous results are valid only while this exact run listens. */
export function isCurrentListeningSession(
  session: InterviewSession,
  candidateSessionId: SessionId,
): boolean {
  return session.state === "listening" && session.sessionId === candidateSessionId;
}

export type InterviewSessionLifecycleEvent =
  | { type: "capture-ready"; sessionId: SessionId }
  | { type: "stop-requested"; sessionId: SessionId }
  | { type: "cleanup-completed"; sessionId: SessionId }
  | { type: "failed"; sessionId: SessionId; code: "capture-failed" | "runtime-failed" };

export type InterviewSessionTransitionResult =
  | { accepted: true; session: InterviewSession }
  | {
      accepted: false;
      reason: "stale-session" | "invalid-transition";
      session: InterviewSession;
    };

/** Pure lifecycle transition; callers own resource cleanup and event publication. */
export function transitionInterviewSession(
  session: InterviewSession,
  event: InterviewSessionLifecycleEvent,
): InterviewSessionTransitionResult {
  if (event.sessionId !== session.sessionId) {
    return { accepted: false, reason: "stale-session", session };
  }

  switch (event.type) {
    case "capture-ready":
      if (session.state !== "starting") break;
      return { accepted: true, session: { ...session, state: "listening" } };
    case "stop-requested":
      if (session.state === "stopping") return { accepted: true, session };
      if (session.state !== "starting" && session.state !== "listening") break;
      return { accepted: true, session: { ...session, state: "stopping" } };
    case "cleanup-completed":
      if (session.state !== "stopping") break;
      return { accepted: true, session: { ...session, state: "stopped" } };
    case "failed":
      if (session.state === "stopped" || session.state === "failed") break;
      return { accepted: true, session: { ...session, state: "failed" } };
  }

  return { accepted: false, reason: "invalid-transition", session };
}

export type InterviewSessionEvent =
  | { type: "session-started"; sessionId: SessionId; conversationId: ConversationId }
  | {
      type: "session-state-changed";
      sessionId: SessionId;
      conversationId: ConversationId;
      state: InterviewSessionState;
    }
  | {
      type: "session-failed";
      sessionId: SessionId;
      conversationId: ConversationId;
      code: "capture-failed" | "runtime-failed";
    }
  | { type: "session-stopped"; sessionId: SessionId; conversationId: ConversationId };

/** 语音能力层产出的领域中立事件；领域的 `reply-invalidated` 由领域自行扩展。 */
export type VoiceDomainEvent =
  | InterviewSessionEvent
  | { type: "transcript-event"; event: TranscriptEvent }
  | InterviewTurnEvent
  | {
      type: "audio-gap";
      sessionId: SessionId;
      source: AudioSource;
      expectedSequence: number;
      receivedSequence: number;
      expectedStartSample: number;
      receivedStartSample: number;
    };

/** 会接入语音能力的产品表面；领域只经 `VoiceTarget` 接入，不进入本层。 */
export type VoiceSurface = "rehearsal" | "assist" | "intake" | "conversation" | "meeting";

/**
 * 麦克风开合策略。常驻形态下本地 VAD 始终运行，只有 `always-on` 让 VAD 语音
 * 直接开输入；`wake-word` 需要本地唤醒词；`push-to-talk` 由显式信号开输入。
 */
export type ListenMode = "always-on" | "push-to-talk" | "wake-word";

/** 输入/输出两条独立状态：朗读中的话不会让输入状态假装成"回复中"。 */
export type VoiceInputState = "idle" | "listening" | "settling" | "submitting";
export type VoiceOutputState = "silent" | "generating" | "speaking";

export interface VoiceState {
  readonly input: VoiceInputState;
  readonly output: VoiceOutputState;
  /** 每次打断递增；迟到结果按它丢弃。 */
  readonly bargeEpoch: number;
}

/**
 * 领域接入点：语音层只认识这个端口，不知道领域的 prompt、工具或 transcript 规则。
 * 结算的轮次交给领域写成 user 消息并启动回复；打断只取消回复，不动采集。
 */
export interface VoiceTarget {
  readonly surface: VoiceSurface;
  /** 确保会话在领域中存在；开麦不自动开场。 */
  prepare(conversationId: string): Promise<void>;
  /** 启用该领域的回复队列；一次会话 start 只调用一次。 */
  activate(): void;
  submitUserTurn(
    conversationId: string,
    turns: readonly CommittedInterviewTurn[],
    text: string,
  ): Promise<void>;
  cancelReply(conversationId: string): boolean;
  /** 收口发起采集的会话；领域自行决定是否真的停。 */
  stop(conversationId: string): void;
}
