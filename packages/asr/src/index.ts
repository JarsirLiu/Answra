export { toBase64, toDataUrl } from "./audio/base64";
export { encodeWavPcm16 } from "./audio/wav";
export {
  ASR_MAX_WAV_BYTES,
  ASR_PROVIDER_ERROR_CODES,
  type AsrAudioInput,
  type AsrProviderErrorCode,
  type AsrProviderOptions,
  type AsrTranscriptionRequest,
  type AsrTranscriptionResult,
  DEFAULT_ASR_TIMEOUT_MS,
  isTranscriptionError,
} from "./contracts";
export {
  AsrProviderError,
  abortedError,
  createRequestSignal,
  httpStatusError,
  isAsrProviderError,
  mapRequestError,
  notConfiguredError,
  readErrorDetail,
} from "./errors";
export type { AsrProviderFactory, AsrProviderPort } from "./port";
export {
  type AsrRecognizer,
  type AsrRecognizerOptions,
  createAsrRecognizer,
} from "./recognizer";
export { createAsrProviderPort } from "./registry";
export { createAsrStrategy } from "./strategies";
export {
  ASR_DEFAULT_STRATEGY,
  ASR_STRATEGIES,
  type AsrStrategy,
  type AsrStrategyId,
} from "./strategies/types";
