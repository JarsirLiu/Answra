/** 本地与云端 adapter 共用的 transcript-event 构造，保证事件形状只有一处定义。 */
import type {
  AudioSegment,
  TranscriptBase,
  TranscriptEvent,
  TranscriptionErrorCode,
} from "../../contracts";

/** 首个转录结果的 revision 从 0 起步（局部单调，重发才递增）。 */
const FIRST_TRANSCRIPT_REVISION = 0;

export function transcriptEvent(
  segment: AudioSegment,
  extra:
    | { kind: "chunk-final"; text: string }
    | { kind: "error"; code: TranscriptionErrorCode; retryable: boolean },
): TranscriptEvent {
  const base: TranscriptBase = {
    sessionId: segment.sessionId,
    source: segment.source,
    utteranceId: segment.utteranceId,
    chunkIndex: segment.chunkIndex,
    startSample: segment.startSample,
    endSample: segment.endSample,
    revision: FIRST_TRANSCRIPT_REVISION,
    boundary: segment.boundary,
  };
  return { ...base, ...extra };
}

export function transcriptErrorEvent(
  segment: AudioSegment,
  code: TranscriptionErrorCode,
  retryable: boolean,
): TranscriptEvent {
  return transcriptEvent(segment, { kind: "error", code, retryable });
}
