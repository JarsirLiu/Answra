/** 宿主唯一入口：组合协议适配器与编排策略。 */
import type { AsrProtocol, AsrProviderCapabilities } from "@answra/shared/asr";
import type {
  AsrProviderOptions,
  AsrTranscriptionRequest,
  AsrTranscriptionResult,
} from "./contracts";
import { createAsrProviderPort } from "./registry";
import { createAsrStrategy } from "./strategies";
import type { AsrStrategyId } from "./strategies/types";

export interface AsrRecognizerOptions {
  readonly strategy?: AsrStrategyId;
}

export interface AsrRecognizer {
  readonly capabilities: AsrProviderCapabilities;
  transcribe(request: AsrTranscriptionRequest): Promise<AsrTranscriptionResult>;
}

/** 唯一构造点；未知协议或未知策略都显式抛 `AsrProviderError`。 */
export function createAsrRecognizer(
  protocol: AsrProtocol,
  provider: AsrProviderOptions,
  options: AsrRecognizerOptions = {},
): AsrRecognizer {
  const port = createAsrProviderPort(protocol, provider);
  // 构造期校验策略，未知策略立即失败，不等到第一次转录。
  const strategy = createAsrStrategy(options.strategy, port);

  return {
    capabilities: port.capabilities,
    transcribe(request: AsrTranscriptionRequest): Promise<AsrTranscriptionResult> {
      return strategy.transcribe(request);
    },
  };
}
