/** 转录编排策略：与协议正交，属于 `@answra/asr` 内部实现，不对用户暴露。 */

/** 首版只有串行；实测并行成为瓶颈时再加有界并行策略。 */
export const ASR_STRATEGIES = ["sequential"] as const;
export type AsrStrategyId = (typeof ASR_STRATEGIES)[number];
export const ASR_DEFAULT_STRATEGY: AsrStrategyId = "sequential";

export interface AsrStrategy {
  transcribe(
    request: import("../contracts").AsrTranscriptionRequest,
  ): Promise<import("../contracts").AsrTranscriptionResult>;
}
