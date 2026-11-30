/** 协议适配器契约：一次调用只发一次 wire 请求。 */
import type { AsrProviderCapabilities } from "@answra/shared/asr";
import type {
  AsrProviderOptions,
  AsrTranscriptionRequest,
  AsrTranscriptionResult,
} from "./contracts";

export interface AsrProviderPort {
  /** 由 adapter 常量声明，不来自远端探测。 */
  readonly capabilities: AsrProviderCapabilities;
  transcribe(request: AsrTranscriptionRequest): Promise<AsrTranscriptionResult>;
}

export type AsrProviderFactory = (options: AsrProviderOptions) => AsrProviderPort;
