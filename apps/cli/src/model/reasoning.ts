/** 推理档位的 CLI 展示投影：把存储值按当前厂商归一，不读写盘、不发请求。 */
import {
  inferChatProviderId,
  normalizeChatProviderId,
  type ReasoningLevel,
  reasoningForProvider,
  reasoningLabel,
} from "@answra/shared";
import type { ModelSettingsSnapshot } from "./ports";

/** 厂商身份与 Key 的判定一致：显式 providerId 优先，否则按端点反查。 */
export function reasoningProviderId(local: {
  readonly providerId?: string;
  readonly baseUrl: string;
}): string {
  return normalizeChatProviderId(local.providerId ?? inferChatProviderId(local.baseUrl));
}

/** 当前厂商实际生效的档位；旧值不被支持时按「未指定」处理。 */
export function effectiveReasoning(status: ModelSettingsSnapshot): ReasoningLevel | undefined {
  return reasoningForProvider(reasoningProviderId(status.local), status.reasoning);
}

/** 状态行用的展示名；未指定或不支持时为空，不显示假的默认档位。 */
export function reasoningStatusLabel(status: ModelSettingsSnapshot): string | undefined {
  const level = effectiveReasoning(status);
  return level === undefined ? undefined : reasoningLabel(level);
}
