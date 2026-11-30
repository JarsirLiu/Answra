/** 策略注册表：未知策略显式失败，不做静默降级。 */
import { AsrProviderError } from "../errors";
import type { AsrProviderPort } from "../port";
import { createSequentialStrategy } from "./sequential";
import { ASR_DEFAULT_STRATEGY, type AsrStrategy, type AsrStrategyId } from "./types";

export function createAsrStrategy(
  id: AsrStrategyId | undefined,
  port: AsrProviderPort,
): AsrStrategy {
  switch (id ?? ASR_DEFAULT_STRATEGY) {
    case "sequential":
      return createSequentialStrategy(port);
    default:
      throw new AsrProviderError("unsupported-protocol", `不支持的 ASR 策略：${String(id)}。`);
  }
}
