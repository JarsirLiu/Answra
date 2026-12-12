/**
 * MiMo-V2.5-ASR 协议：POST {baseUrl}/chat/completions。
 *
 * 预设 baseUrl 已含 `/v1`，因此这里只拼 `/chat/completions`。音频封成 WAV
 * 后转 Data URL，放进 `messages[].content[].input_audio`；用 `api-key` 头，
 * `asr_options.language` 取 auto/zh/en。
 *
 * 官方文档未给响应示例：按 OpenAI chat completion 惯例解析并做多形状兜底，
 * 真实端点字段必须在实机验证中锁定后收敛。
 */
import type { AsrProviderCapabilities } from "@answra/shared/asr";
import { toDataUrl } from "../audio/base64";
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

const CHAT_COMPLETIONS_PATH = "/chat/completions";

const CAPABILITIES: AsrProviderCapabilities = {
  streaming: false,
  languages: ["auto", "zh", "en"],
  maxBytes: ASR_MAX_WAV_BYTES,
  supportsLanguageHint: true,
};

export function createMimoChatAudioProvider(options: AsrProviderOptions): AsrProviderPort {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_ASR_TIMEOUT_MS;
  const endpoint = `${trimTrailingSlash(options.baseUrl)}${CHAT_COMPLETIONS_PATH}`;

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
      const body = {
        model: options.model,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "input_audio",
                input_audio: { data: toDataUrl("audio/wav", wav) },
              },
            ],
          },
        ],
        asr_options: { language: request.language ?? "auto" },
      };

      let response: Response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "api-key": options.apiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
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

      return { text: extractTranscript(payload) };
    },
  };
}

/** 多形状兜底；任何一条命中即返回，全部落空才报错，不猜测或拼接文本。 */
function extractTranscript(payload: unknown): string {
  const root = asRecord(payload);
  const choices = Array.isArray(root?.choices) ? root.choices : [];
  const first = asRecord(choices[0]);
  const content = asRecord(first?.message)?.content;

  // 命中字段但文本为空 = 这一段没有语音，交给上层按空 chunk 处理；
  // 只有完全匹配不到任何转录形状时才 fail-closed。
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    for (const part of content) {
      const text = asRecord(part)?.text;
      if (typeof text === "string") return text.trim();
    }
  }
  if (typeof first?.text === "string") return first.text.trim();

  throw new AsrProviderError("provider-error", "ASR 端点响应缺少可识别的转录文本。");
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}
