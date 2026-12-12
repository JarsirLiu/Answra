/**
 * OpenAI 兼容转录协议：POST {baseUrl}/audio/transcriptions。
 *
 * 输入是裸 PCM，封成 16-bit mono WAV 后以 multipart/form-data 上传；
 * 从响应 `text` 字段取转录，非字符串或空串一律按 provider-error 处理。
 */
import type { AsrProviderCapabilities } from "@answra/shared/asr";
import { encodeWavPcm16 } from "../audio/wav";
import {
  ASR_MAX_WAV_BYTES,
  type AsrProviderOptions,
  type AsrTranscriptionRequest,
  type AsrTranscriptionResult,
  DEFAULT_ASR_TIMEOUT_MS,
} from "../contracts";
import {
  AsrProviderError,
  createRequestSignal,
  httpStatusError,
  mapRequestError,
  readErrorDetail,
} from "../errors";
import type { AsrProviderPort } from "../port";

const TRANSCRIPTIONS_PATH = "/audio/transcriptions";

const CAPABILITIES: AsrProviderCapabilities = {
  streaming: false,
  languages: ["auto", "zh", "en"],
  maxBytes: ASR_MAX_WAV_BYTES,
  supportsLanguageHint: true,
};

export function createOpenAiTranscriptionsProvider(options: AsrProviderOptions): AsrProviderPort {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_ASR_TIMEOUT_MS;
  const endpoint = `${trimTrailingSlash(options.baseUrl)}${TRANSCRIPTIONS_PATH}`;

  return {
    capabilities: CAPABILITIES,

    async transcribe(request: AsrTranscriptionRequest): Promise<AsrTranscriptionResult> {
      const wav = encodeWavPcm16(request.audio);
      if (wav.byteLength <= 44) {
        throw new AsrProviderError("audio-too-short", "音频数据为空。");
      }
      if (wav.byteLength > CAPABILITIES.maxBytes) {
        throw new AsrProviderError("audio-too-long", "音频超过单次请求上限。");
      }

      const signal = createRequestSignal(request.signal, timeoutMs);
      const form = new FormData();
      // 显式拷贝到 ArrayBuffer 视图，满足 BlobPart 对 Uint8Array<ArrayBuffer> 的约束。
      form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "segment.wav");
      form.append("model", options.model);
      form.append("response_format", "json");
      if (request.language !== undefined) form.append("language", request.language);

      let response: Response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: { Authorization: `Bearer ${options.apiKey}` },
          body: form,
          signal,
        });
      } catch (error) {
        throw mapRequestError(error, signal);
      }

      if (!response.ok) {
        throw httpStatusError(response.status, await readErrorDetail(response));
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch (error) {
        throw mapRequestError(error, signal);
      }

      // 空串表示这一段没有可识别语音，是正常结果；缺字段才是坏响应。
      const text = asRecord(payload)?.text;
      if (typeof text !== "string") {
        throw new AsrProviderError("provider-error", "ASR 端点响应缺少 text 字段。");
      }
      return { text: text.trim() };
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}
