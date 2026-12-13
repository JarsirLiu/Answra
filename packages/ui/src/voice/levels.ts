/** 采集侧保留的最近电平槽位数；所有展示面按同一数量铺满，保证时间窗口一致。 */
export const VOICE_LEVEL_WINDOW = 48;

/**
 * 显示增益：worklet 给出的是原始 RMS，日常说话只有零点零几，直接画高度几乎是一条直线。
 * 数据本身仍是真实电平，放大只发生在展示侧，消费方按需使用。
 */
export const VOICE_LEVEL_GAIN = 12;

/** 把原始 RMS 映射成 0..1 的展示电平；静默就是 0，不额外加底。 */
export function toDisplayLevel(level: number): number {
  return Math.min(1, Math.max(0, level) * VOICE_LEVEL_GAIN);
}
