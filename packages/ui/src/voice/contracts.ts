/**
 * 语音采集的宿主端口：renderer 只负责媒体、重采样与电平，会话、模型和领域策略都在宿主。
 *
 * 这一层刻意不出现具体领域：任何「持续监听 + 分段上行 + 回声证据」的语音能力
 * （面试演练、面试辅助、会议记录）都能复用同一套采集实现，由各自的适配器提供端口。
 */

/** 宿主分配的单次采集会话；生命周期由端口的 start/stop 决定。 */
export interface VoiceCaptureSession {
  sessionId: string;
}

/** 一帧 16 kHz 单声道 PCM16；与上层线协议字段一一对应，不做二次包装。 */
export interface VoicePcmFrame {
  sessionId: string;
  source: "candidate";
  sequence: number;
  startSample: number;
  sampleRate: 16_000;
  channels: 1;
  encoding: "pcm_s16le";
  pcm: Uint8Array;
}

/** 100 ms 一次的回声证据；只用于宿主的打断门控，不进入转写。 */
export interface VoiceInputSignal {
  sessionId: string;
  echoScore: number;
  micEnergy: number;
  noiseFloor: number;
}

/** 宿主回补的发送额度：采集侧按额度限流，避免无限堆积未处理音频。 */
export interface VoiceAudioCredit {
  sessionId: string;
  count: number;
}

/**
 * 采集侧需要的全部宿主能力。
 *
 * 实现方只做协议映射：不复制采集算法、不判断模式、不决定打断策略。
 */
export interface VoiceCapturePort {
  /** 必须在用户手势内调用：宿主据此放行媒体权限并建立会话。 */
  start(): Promise<VoiceCaptureSession>;
  /** 媒体链路就绪；宿主从这里开始接收帧。 */
  markReady(sessionId: string): Promise<void>;
  /** 采集侧故障：宿主据此收口会话，不再等待后续帧。 */
  failCapture(sessionId: string): Promise<void>;
  /** 正常结束：停空闲、等落账；可重复调用。 */
  stopSession(sessionId: string): Promise<void>;
  sendFrame(frame: VoicePcmFrame): void;
  reportSignal(signal: VoiceInputSignal): void;
  /** 订阅额度回补；宿主不支持限流时可以返回 undefined。 */
  onCredit(listener: (credit: VoiceAudioCredit) => void): (() => void) | undefined;
}
