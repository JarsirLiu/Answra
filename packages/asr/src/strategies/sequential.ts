/** 串行策略：一次只跑一段。会话级串行由调用方（pump 的 chain）保证。 */
import type { AsrTranscriptionRequest, AsrTranscriptionResult } from "../contracts";
import type { AsrProviderPort } from "../port";
import type { AsrStrategy } from "./types";

export function createSequentialStrategy(port: AsrProviderPort): AsrStrategy {
  return {
    transcribe(request: AsrTranscriptionRequest): Promise<AsrTranscriptionResult> {
      return port.transcribe(request);
    },
  };
}
