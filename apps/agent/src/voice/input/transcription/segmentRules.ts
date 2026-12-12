/** 分段时长与“是否还值得送去识别”的纯规则，本地与云端 adapter 共用。 */
import type { AudioSegment } from "../../contracts";
import { MIN_TRANSCRIBABLE_SEGMENT_MS } from "../vad/config";

/** 分段时长（毫秒）；采样范围是半开区间。 */
export function segmentDurationMs(segment: AudioSegment): number {
  return ((segment.endSample - segment.startSample) / segment.sampleRate) * 1_000;
}

/**
 * 强切留下的 continuation 尾块：切点之后只剩不到一个最小编码单位。
 *
 * 这不是“识别失败”，而是这一段没有可转录的语音：强切为了停在最低能量窗，
 * 经常把切点落在句子尾部的静音里；用户随后收口时，这个 chunk 只剩 0–300ms。
 * 本地引擎会抛 Reshape 异常，云端也只会返回空串。它必须按空 chunk-final 收尾，
 * 不能让一个尾块把整段 utterance 判成 incomplete 而丢弃全部已识别文本。
 */
export function isUntranscribableTail(segment: AudioSegment): boolean {
  return segment.chunkIndex > 0 && segmentDurationMs(segment) < MIN_TRANSCRIBABLE_SEGMENT_MS;
}
