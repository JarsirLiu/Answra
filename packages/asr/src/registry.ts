/** 协议注册表：唯一构造点，未知协议显式失败，不做静默降级。 */
import type { AsrProtocol } from "@answra/shared/asr";
import { AsrProviderError } from "./errors";
import type { AsrProviderFactory, AsrProviderPort } from "./port";
import { createDeepSeekAsrProvider } from "./protocols/deepseekAsr";
import { createMimoChatAudioProvider } from "./protocols/mimoChatAudio";
import { createOpenAiTranscriptionsProvider } from "./protocols/openAiTranscriptions";

const FACTORIES: Readonly<Record<AsrProtocol, AsrProviderFactory>> = {
  "openai-transcriptions": createOpenAiTranscriptionsProvider,
  "mimo-chat-audio": createMimoChatAudioProvider,
  "deepseek-asr": createDeepSeekAsrProvider,
};

export function createAsrProviderPort(
  protocol: AsrProtocol,
  options: Parameters<AsrProviderFactory>[0],
): AsrProviderPort {
  const factory = FACTORIES[protocol] as AsrProviderFactory | undefined;
  if (factory === undefined) {
    throw new AsrProviderError("unsupported-protocol", `不支持的 ASR 协议：${String(protocol)}。`);
  }
  return factory(options);
}
