/** @answra/agent 的离线评测入口；向根级评测工具开放真实链路组件。 */

export type { AudioSegment, PcmFrame } from "../voice/contracts";
export { conversationId, sessionId } from "../voice/contracts";
export { InterviewAudioIngress } from "../voice/input/ingress";
export { LocalParaformerAdapter } from "../voice/input/transcription/local/adapter";
export type { OfflineRecognizerModule } from "../voice/input/transcription/local/recognizerPort";
export { TEN_VAD_ONSET_THRESHOLD, VAD_CLOSE_SILENCE_MS } from "../voice/input/vad/config";
export { InterviewVadPipeline } from "../voice/input/vad/pipeline";
export { createTenVadEngine } from "../voice/input/vad/tenVadEngine";
