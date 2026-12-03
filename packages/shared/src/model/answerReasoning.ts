/**
 * 答题推理强度：厂商无关的档位，按当前 provider 翻译成各家的请求字段。
 *
 * 只服务截图答题；聊天不读取这里。字段名与可选值按 2026 年各厂商官方文档核对，
 * 厂商/型号差异仍然存在（例如 Kimi K3 只认 reasoning_effort、K2.6 只认 thinking），
 * 因此选项按 provider 收敛，不按模型名猜能力。
 */
import { CUSTOM_CHAT_PROVIDER_ID } from "./catalog";

export type AnswerReasoningLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** 未配置时答题使用的默认档位。 */
export const ANSWER_REASONING_DEFAULT: AnswerReasoningLevel = "low";

export interface AnswerReasoningOption {
  readonly level: AnswerReasoningLevel;
  readonly label: string;
}

const LABELS: Readonly<Record<AnswerReasoningLevel, string>> = {
  off: "关闭思考",
  minimal: "最低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "更高",
  max: "最高",
};

/** 各家实际可选的档位；没列出的档位不展示，也不发送。 */
const PROVIDER_LEVELS: Readonly<Record<string, readonly AnswerReasoningLevel[]>> = {
  openai: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
  deepseek: ["off", "low", "high", "max"],
  qwen: ["off", "low", "medium", "high"],
  moonshot: ["off", "low", "high", "max"],
  minimax: ["off", "low", "medium", "high", "xhigh", "max"],
  nvidia: ["off", "low", "medium", "high"],
  custom: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
};

/** 目录外端点与空值按自定义端点处理。 */
const FALLBACK_LEVELS: readonly AnswerReasoningLevel[] = PROVIDER_LEVELS[
  CUSTOM_CHAT_PROVIDER_ID
] ?? ["off", "low", "medium", "high", "max"];

export function answerReasoningOptions(providerId: string): readonly AnswerReasoningOption[] {
  const levels = PROVIDER_LEVELS[providerId] ?? FALLBACK_LEVELS;
  return levels.map((level) => ({ level, label: LABELS[level] }));
}

export function normalizeAnswerReasoningLevel(value: unknown): AnswerReasoningLevel | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (text === "") return undefined;
  return Object.hasOwn(LABELS, text) ? (text as AnswerReasoningLevel) : undefined;
}

/** 当前 provider 支持的档位；切到别家后旧档位不再生效，返回 undefined 表示按默认处理。 */
export function answerReasoningForProvider(
  providerId: string,
  level: unknown,
): AnswerReasoningLevel | undefined {
  const normalized = normalizeAnswerReasoningLevel(level);
  if (normalized === undefined) return undefined;
  return answerReasoningOptions(providerId).some((option) => option.level === normalized)
    ? normalized
    : undefined;
}

/**
 * 把档位翻成当前 provider 的请求字段：
 *
 * - OpenAI / 自定义：`reasoningEffort`（SDK 会写成 `reasoning_effort`）；
 * - DeepSeek：`thinking` 负责开关，`reasoning_effort` 负责强度；
 * - 通义千问：`enable_thinking` + `thinking_budget`；
 * - Moonshot：K2.x 的 `thinking` 关闭，K3 的 `reasoning_effort` 档位；
 * - MiniMax：`thinking` 关闭 + `reasoning_effort`；
 * - NVIDIA NIM：`chat_template_kwargs.enable_thinking` 关闭，强度走 `reasoning_effort`。
 */
export function answerReasoningProviderOptions(
  providerId: string,
  level?: unknown,
): Readonly<Record<string, unknown>> {
  const selected = answerReasoningForProvider(providerId, level) ?? ANSWER_REASONING_DEFAULT;
  switch (providerId) {
    case "deepseek":
      return selected === "off"
        ? { thinking: { type: "disabled" } }
        : { reasoningEffort: selected };
    case "qwen":
      return selected === "off"
        ? { enable_thinking: false }
        : { enable_thinking: true, thinking_budget: QWEN_THINKING_BUDGET[selected] };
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
    default:
      return { reasoningEffort: selected === "off" ? "none" : selected };
  }
}

const QWEN_THINKING_BUDGET: Readonly<Record<AnswerReasoningLevel, number>> = {
  off: 0,
  minimal: 4096,
  low: 4096,
  medium: 16384,
  high: 65536,
  xhigh: 65536,
  max: 65536,
};
