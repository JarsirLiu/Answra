/**
 * 开口打断的回声门控：只读采集侧证据，不依赖设备是否真的启用了 AEC。
 *
 * 门控只回答“这次开口是不是 AI 自己的声音”，不执行打断；执行由宿主完成。
 * 阈值是首版占位值，必须用真实外放样本校准，不能把单台设备的 AEC 表现当结论。
 */

export interface EchoEvidence {
  /** 麦克风能量中被播放参考解释掉的比例（0..1）。 */
  readonly echoScore: number;
  /** 当前窗口麦克风 RMS（0..1）。 */
  readonly micEnergy: number;
  /** 无播放时的底噪 RMS（0..1）。 */
  readonly noiseFloor: number;
}

export type EchoGateDecision = "interrupt" | "suppress";

/** 参考解释比例达到该值即判为纯回声；双讲会显著低于它。 */
export const ECHO_DOMINANT_SCORE = 0.65;

/** 近端语音的绝对能量下限；低于它只可能是底噪或 AEC 残留。 */
export const NEAR_END_MIN_ENERGY = 0.004;

/** 底噪自适应倍率：能量至少高于底噪这么多倍才可能是人在说话。 */
export const NEAR_END_NOISE_MULTIPLIER = 3;

/**
 * `interrupt`：接受这次开口，宿主应停朗读并取消回复。
 * `suppress`：判为自回声，宿主应丢弃这一整句 utterance，不打断、不转写。
 *
 * 没有证据时保守地接受：旧宿主不报证据时不能因此永远无法打断；
 * 真实回声由 AEC 或后续的参考信号继续收敛。
 */
export function decideEchoGate(evidence: EchoEvidence | undefined): EchoGateDecision {
  if (evidence === undefined) return "interrupt";
  const nearEndFloor = Math.max(
    NEAR_END_MIN_ENERGY,
    evidence.noiseFloor * NEAR_END_NOISE_MULTIPLIER,
  );
  if (evidence.micEnergy < nearEndFloor) return "suppress";
  if (evidence.echoScore >= ECHO_DOMINANT_SCORE) return "suppress";
  return "interrupt";
}
