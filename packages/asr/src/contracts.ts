/** 转录输入输出：这里是一次 wire 请求的形状，不含任何厂商字段。 */
import { TRANSCRIPTION_ERROR_CODES, type TranscriptionErrorCode } from "@answra/shared/asr";

/** 与协议无关的音频输入：裸 PCM，协议适配器内部决定封 WAV 还是 Base64。 */
export interface AsrAudioInput {
  readonly pcm: Uint8Array;
  readonly sampleRate: number;
  readonly channels: 1;
}

export interface AsrTranscriptionRequest {
  readonly audio: AsrAudioInput;
  /** 语言提示；不传表示自动检测。 */
  readonly language?: string;
  readonly signal?: AbortSignal;
}

export interface AsrTranscriptionResult {
  readonly text: string;
  /** 端点回报的实际语言；拿不到就不填，不估算。 */
  readonly language?: string;
}

export interface AsrProviderOptions {
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  /** 协议内或厂商私有的非 secret 参数。 */
  readonly options?: Readonly<Record<string, unknown>>;
  /** 测试注入；缺省用 globalThis.fetch。 */
  readonly fetch?: typeof fetch;
  /** 单段转录超时；缺省使用 DEFAULT_ASR_TIMEOUT_MS。 */
  readonly timeoutMs?: number;
}

export const DEFAULT_ASR_TIMEOUT_MS = 30_000;

/** 客户端保守字节上限（MiMo 文档上限 10 MB）；与 adapter capabilities 取小。 */
export const ASR_MAX_WAV_BYTES = 10 * 1024 * 1024;

/**
 * 包内错误码 = 共享转录码 + 包专属配置/协议码。
 * `provider-rejected`（HTTP 成功但响应不可用）归入 `provider-error`。
 */
export const ASR_PROVIDER_ERROR_CODES = [
  ...TRANSCRIPTION_ERROR_CODES,
  "not-configured",
  "unsupported-protocol",
] as const;
export type AsrProviderErrorCode = (typeof ASR_PROVIDER_ERROR_CODES)[number];

export function isTranscriptionError(code: AsrProviderErrorCode): code is TranscriptionErrorCode {
  return (TRANSCRIPTION_ERROR_CODES as readonly string[]).includes(code);
}
