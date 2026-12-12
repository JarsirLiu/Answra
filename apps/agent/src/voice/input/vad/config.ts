import { PCM_FRAME_MAX_SAMPLES } from "../../contracts";

/**
 * 会话 VAD 的调参加工值。全部为占位默认值：10-16 Note 约定真实阈值必须等到
 * 阶段 8 用 Windows loopback + 带标注中英文面试样本校准后才能宣称可靠。
 */

/** 分段与事件时间轴统一以 16 kHz 单声道采样计数表示。 */
export const VAD_SAMPLE_RATE = 16_000;

/** TEN VAD 原生分析窗：256 样本 = 16 ms。 */
export const TEN_VAD_HOP_SAMPLES = 256;

/** 喂给 `_ten_vad_create` 的检测阈值；flag 由引擎按该阈值直接给出。 */
export const TEN_VAD_ONSET_THRESHOLD = 0.5;

/** 真语音最短时长：低于该值的短噪声 blip 不产出任何 utterance。 */
export const VAD_MIN_SPEECH_MS = 250;

/**
 * 未接入语义端点判定模型时的固定结束兜底。
 *
 * 这不是“暂停”阈值：当前 SpeechActivityDetector 只有 started/ended 两个
 * 内部边界，因此必须等待足够长的静音才允许封口。接入 smart-turn 后，
 * 该值只应作为 judge 不可用时的显式降级策略。
 */
export const VAD_CLOSE_SILENCE_MS = 1_200;

/** speech-started 事件回溯携带的最长 pre-roll 时长。 */
export const VAD_PRE_ROLL_MS = 300;

/**
 * 本地批式识别器的单个 chunk 上限；达到后按最低 RMS 强切为 continuation。
 * 本地引擎逐段同步解码，块越长阻塞越久，这个值不是云端的最优解。
 */
export const VAD_MAX_CHUNK_MS = 4_500;

/**
 * 云端批式 ASR 的强切上限。云端端点能一次处理长语音（2026-12-12 用真实样本
 * 实测 DeepSeek：64s 一次请求返回全文，而 4.5s 逐段返回出现
 * 「线程池→现城池」「告警→告景」等错误），因此 30s 只是内存与请求体积的
 * 安全阀，不是目标分段长度。低于该值的整段回答不会再被切碎。
 */
export const VAD_MAX_CLOUD_CHUNK_MS = 30_000;

/** 任何 continuation 分片都必须满足本地批式识别器的最短可解码长度。 */
export const MIN_TRANSCRIBABLE_SEGMENT_MS = 300;

/** 强切时与后继 chunk 重放重叠的采样数：1 帧承载，转录按稳定范围去重。 */
export const VAD_CHUNK_OVERLAP_SAMPLES = PCM_FRAME_MAX_SAMPLES;

/**
 * 模块加载完成前每源最多缓冲的 PCM 帧数（面试帧每 100ms 一帧）。
 * 超出即显式失败，不允许无界排队。
 */
export const VAD_WARMUP_PENDING_FRAMES = 16;

/** 音频裂口最多补静默的帧数（8 帧 = 800ms）；更长的裂口记为运行时失败。 */
export const VAD_MAX_GAP_FRAMES = 8;

/** 阶段 3 的分段暂存上限（每会话）；阶段 4 的消费者接管后移除。 */
export const VAD_STAGING_SEGMENT_LIMIT = 32;

/** 将毫秒换算为 VAD_SAMPLE_RATE 下的采样数。 */
export function msToSamples(ms: number): number {
  return Math.round((ms / 1_000) * VAD_SAMPLE_RATE);
}
