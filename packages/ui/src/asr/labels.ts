import type { AsrProtocol } from "@answra/shared";

export const ASR_PROTOCOL_LABELS: Record<AsrProtocol, string> = {
  "openai-transcriptions": "OpenAI 转录",
  "mimo-chat-audio": "MiMo 对话音频",
  "deepseek-asr": "DeepSeek 转录",
};
