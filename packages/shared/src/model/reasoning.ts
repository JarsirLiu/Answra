/**
 * 统一推理强度：聊天与答题共用一个存储值，档位按当前 provider 收敛。
 *
 * 未设置、或旧档位不被当前厂商支持时**不发送任何推理参数**，由厂商端点决定默认强度；
 * 保底不发 `low`，也不按模型名猜能力。字段名与可选值按 2026 年各厂商官方文档核对，
 * 厂商/型号差异仍然存在（例如 Kimi K3 只认 reasoning_effort、K2.6 只认 thinking），
 * 因此选项按 provider 收敛。
 *
 * 目录里的每家 chat provider 都必须在这里有显式档位：缺项会静默落到 custom 的全档位，
 * 把厂商不接受的档位发出去（MiMo 的 `none` 直接 400）。`hasExplicitReasoningPolicy`
 * 就是给守卫判断这件事用的。
 */
import { CUSTOM_CHAT_PROVIDER_ID } from "./catalog";

export type ReasoningLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/**
 * 答题端点的固定推理强度：答题不参与用户设置，始终按 `low` 发送。
 * 只在这里定义一次；桌面答题端点与 CLI 都读取它，不另写常量。
 */
export const ANSWER_REASONING_LEVEL: ReasoningLevel = "low";

export interface ReasoningOption {
  readonly level: ReasoningLevel;
  readonly label: string;
}

const LABELS: Readonly<Record<ReasoningLevel, string>> = {
  off: "关闭思考",
  minimal: "最低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "更高",
  max: "最高",
};

/** 各家实际可选的档位；没列出的档位不展示，也不发送。 */
const PROVIDER_LEVELS: Readonly<Record<string, readonly ReasoningLevel[]>> = {
  openai: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
  deepseek: ["off", "low", "high", "max"],
  qwen: ["off", "low", "medium", "high"],
  // 智谱 GLM-5.x 只认 low/high/max；关闭思考走 `thinking.type=disabled`，
  // 未用真实 Key 验证，先不展示 `off`，避免选「关闭」却仍按 max 思考。
  zhipu: ["low", "high", "max"],
  moonshot: ["off", "low", "high", "max"],
  minimax: ["off", "low", "medium", "high", "xhigh", "max"],
  nvidia: ["off", "low", "medium", "high"],
  // MiMo 的 `reasoning_effort` 只接受 low/medium/high；关闭思考只能走 `thinking.type=disabled`。
  mimo: ["off", "low", "medium", "high"],
  // OpenCode Go 网关实测接受 none/minimal/low/xhigh/max，全部档位可用。
  opencode: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
  custom: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
};

/** 目录外端点与空值按自定义端点处理。 */
const FALLBACK_LEVELS: readonly ReasoningLevel[] = PROVIDER_LEVELS[CUSTOM_CHAT_PROVIDER_ID] ?? [
  "off",
  "low",
  "medium",
  "high",
  "max",
];

/** 该 provider 是否有显式档位策略；目录新增供应商时用它保证不会静默走 custom 兜底。 */
export function hasExplicitReasoningPolicy(providerId: string): boolean {
  return Object.hasOwn(PROVIDER_LEVELS, providerId);
}

export function reasoningOptions(providerId: string): readonly ReasoningOption[] {
  const levels = PROVIDER_LEVELS[providerId] ?? FALLBACK_LEVELS;
  return levels.map((level) => ({ level, label: LABELS[level] }));
}

/** 档位的展示名；只接受规范化后的值，不在这里做校验。 */
export function reasoningLabel(level: ReasoningLevel): string {
  return LABELS[level];
}

export function normalizeReasoningLevel(value: unknown): ReasoningLevel | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (text === "") return undefined;
  return Object.hasOwn(LABELS, text) ? (text as ReasoningLevel) : undefined;
}

/** 当前 provider 支持的档位；切到别家后旧档位不再生效，返回 undefined 表示按默认处理。 */
export function reasoningForProvider(
  providerId: string,
  level: unknown,
): ReasoningLevel | undefined {
  const normalized = normalizeReasoningLevel(level);
  if (normalized === undefined) return undefined;
  return reasoningOptions(providerId).some((option) => option.level === normalized)
    ? normalized
    : undefined;
}

/**
 * 把档位翻成当前 provider 的请求字段；没有显式档位或档位不受支持时返回 undefined，
 * 表示**不发参数**、尊重厂商默认强度。
 *
 * - OpenAI / 自定义：`reasoningEffort`（SDK 会写成 `reasoning_effort`）；
 * - DeepSeek：`thinking` 负责开关，`reasoning_effort` 负责强度；
 * - 通义千问：`enable_thinking` + `thinking_budget`；
 * - 智谱 GLM：只有 `reasoning_effort` 三档；
 * - Moonshot：K2.x 的 `thinking` 关闭，K3 的 `reasoning_effort` 档位；
 * - MiniMax：`thinking` 关闭 + `reasoning_effort`；
 * - NVIDIA NIM：`chat_template_kwargs.enable_thinking` 关闭，强度走 `reasoning_effort`；
 * - MiMo：`thinking` 关闭 + `reasoning_effort`（只认 low/medium/high）；
 * - OpenCode Go：网关接受 `reasoning_effort` 全部档位，关闭映射成 `none`。
 */
export function reasoningProviderOptions(
  providerId: string,
  level?: unknown,
): Readonly<Record<string, unknown>> | undefined {
  const selected = reasoningForProvider(providerId, level);
  if (selected === undefined) return undefined;
  switch (providerId) {
    case "deepseek":
      return selected === "off"
        ? { thinking: { type: "disabled" } }
        : { reasoningEffort: selected };
    case "qwen":
      return selected === "off"
        ? { enable_thinking: false }
        : { enable_thinking: true, thinking_budget: QWEN_THINKING_BUDGET[selected] };
    case "zhipu":
      return { reasoningEffort: selected };
    case "moonshot":
      return selected === "off"
        ? { thinking: { type: "disabled" } }
        : { reasoningEffort: selected };
    case "minimax":
      return selected === "off"
        ? { thinking: { type: "disabled" } }
        : { reasoningEffort: selected };
    case "nvidia":
      return selected === "off"
        ? { chat_template_kwargs: { enable_thinking: false } }
        : { reasoningEffort: selected };
    case "mimo":
      return selected === "off"
        ? { thinking: { type: "disabled" } }
        : { reasoningEffort: selected };
    case "opencode":
      return { reasoningEffort: selected === "off" ? "none" : selected };
    default:
      return { reasoningEffort: selected === "off" ? "none" : selected };
  }
}

const QWEN_THINKING_BUDGET: Readonly<Record<ReasoningLevel, number>> = {
  off: 0,
  minimal: 4096,
  low: 4096,
  medium: 16384,
  high: 65536,
  xhigh: 65536,
  max: 65536,
};
