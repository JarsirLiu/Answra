/**
 * DeepSeek 语音识别协议：POST {baseUrl}/tools/asr。
 *
 * 预设 baseUrl 已含 `/v1`（`https://api.deepseek.com/v1`），这里只拼 `/tools/asr`。
 * 音频封成 16-bit mono WAV 后放进 multipart 的 `file` 字段，用 Bearer 鉴权；
 * 端点没有语种与模型参数，按音频内容自动识别，一次请求返回整段文本。
 * 文档上限 8 MiB / 120 秒：字节上限在这里拒绝，时长由 VAD 段长保证。
 */
import type { AsrProviderCapabilities } from "@answra/shared/asr";
import { encodeWavPcm16 } from "../audio/wav";
import {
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

const ASR_PATH = "/tools/asr";

/** 文档上限 8 MiB；比共享默认 10 MiB 更保守。 */
const MAX_WAV_BYTES = 8 * 1024 * 1024;

const CAPABILITIES: AsrProviderCapabilities = {
  streaming: false,
  // 端点不接受语种参数，空数组表示自动检测。
  languages: [],
  maxBytes: MAX_WAV_BYTES,
  supportsLanguageHint: false,
};

export function createDeepSeekAsrProvider(options: AsrProviderOptions): AsrProviderPort {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_ASR_TIMEOUT_MS;
  const endpoint = `${trimTrailingSlash(options.baseUrl)}${ASR_PATH}`;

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

      // `text: ""` 是端点对静音/无语音段的正常回答，不是协议错误；
      // 只有字段缺失或类型不对才是不可用的响应。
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
