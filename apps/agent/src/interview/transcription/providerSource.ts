/**
 * 会话级转录 provider 装配：本地与云端显式二选一。
 *
 * pump 只依赖 `SegmentTranscriptionProvider`；装配点独占本地引擎加载与云端
 * HTTP adapter 构造，VAD / turn / reply 语义不变。Key 只随会话命令进入内存，
 * 不写盘、不进日志。
 */
import {
  type AsrProviderErrorCode,
  type AsrRecognizer,
  createAsrRecognizer,
  isAsrProviderError,
  isTranscriptionError,
} from "@answra/asr";
import type { AsrTranscriptionConfig, TranscriptionErrorCode } from "@answra/shared/asr";
import type { AudioSegment, TranscriptEvent } from "../contracts";
import { MIN_TRANSCRIBABLE_SEGMENT_MS } from "../vad/config";
import { LocalParaformerAdapter } from "./local/adapter";
import type { RecognizerSource } from "./local/recognizerPort";
import { transcriptErrorEvent, transcriptEvent } from "./transcriptEvents";

/** pump 消费的段式转录端口；本地与云端实现同一形状。 */
export interface SegmentTranscriptionProvider {
  readonly inputMode: "segment";
  transcribe(segment: AudioSegment, signal: AbortSignal): Promise<readonly TranscriptEvent[]>;
}

/** 桌面按会话注入的云端转录配置；权威定义在 `@answra/shared/asr`。 */
export type CloudTranscriptionConfig = AsrTranscriptionConfig;

/**
 * 会话级装配点。`load(undefined)` 走本地，`load(config)` 走云端；
 * 同一次会话只调用一次，调用方负责按会话缓存，禁止混用两种 provider。
 */
export interface TranscriptionProviderSource {
  load(config?: CloudTranscriptionConfig): Promise<SegmentTranscriptionProvider>;
}

export function createTranscriptionProviderSource(
  recognizer: RecognizerSource,
): TranscriptionProviderSource {
  let local: Promise<SegmentTranscriptionProvider> | undefined;

  return {
    load(config) {
      if (config === undefined) {
        local ??= recognizer
          .load()
          .then((assembly) => new LocalParaformerAdapter(assembly) as SegmentTranscriptionProvider);
        return local;
      }
      const cloud = createAsrRecognizer(config.protocol, {
        baseUrl: config.baseUrl,
        model: config.model,
        apiKey: config.apiKey,
      });
      return Promise.resolve(
        new CloudSegmentTranscriptionAdapter(cloud) as SegmentTranscriptionProvider,
      );
    },
  };
}

/** 云端 adapter：把宿主无关的 AsrRecognizer 映射到领域 transcript 事件。 */
class CloudSegmentTranscriptionAdapter implements SegmentTranscriptionProvider {
  readonly inputMode = "segment" as const;

  constructor(private readonly recognizer: AsrRecognizer) {}

  async transcribe(
    segment: AudioSegment,
    signal: AbortSignal,
  ): Promise<readonly TranscriptEvent[]> {
    const durationMs = ((segment.endSample - segment.startSample) / segment.sampleRate) * 1_000;
    if (durationMs < MIN_TRANSCRIBABLE_SEGMENT_MS) {
      return [transcriptErrorEvent(segment, "audio-too-short", false)];
    }
    if (signal.aborted) return [transcriptErrorEvent(segment, "cancelled", false)];

    try {
      const result = await this.recognizer.transcribe({
        audio: { pcm: segment.pcm, sampleRate: segment.sampleRate, channels: 1 },
        signal,
      });
      // 迟到结果不得投递给已失效会话，与本地路径保持同一取消语义。
      if (signal.aborted) return [transcriptErrorEvent(segment, "cancelled", false)];
      return [transcriptEvent(segment, { kind: "chunk-final", text: result.text })];
    } catch (error) {
      const code = isAsrProviderError(error) ? mapErrorCode(error.code) : "provider-error";
      const retryable = isAsrProviderError(error) ? error.retryable : false;
      return [transcriptErrorEvent(segment, code, retryable)];
    }
  }
}

function mapErrorCode(code: AsrProviderErrorCode): TranscriptionErrorCode {
  return isTranscriptionError(code) ? code : "provider-error";
}
