/**
 * 答题推理强度：厂商无关的档位，按当前 provider 翻译成各家的请求字段。
 *
 * 只服务截图答题；聊天不读取这里。字段名与可选值按 2026 年各厂商官方文档核对，
 * 厂商/型号差异仍然存在（例如 Kimi K3 只认 reasoning_effort、K2.6 只认 thinking），
 * 因此选项按 provider 收敛，不按模型名猜能力。
 *
 * 目录里的每家 chat provider 都必须在这里有显式档位：缺项会静默落到 custom 的全档位，
 * 把厂商不接受的档位发出去（MiMo 的 `none` 直接 400）。`hasExplicitAnswerReasoningPolicy`
 * 就是给守卫判断这件事用的。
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
const FALLBACK_LEVELS: readonly AnswerReasoningLevel[] = PROVIDER_LEVELS[
  CUSTOM_CHAT_PROVIDER_ID
] ?? ["off", "low", "medium", "high", "max"];

/** 该 provider 是否有显式档位策略；目录新增供应商时用它保证不会静默走 custom 兜底。 */
export function hasExplicitAnswerReasoningPolicy(providerId: string): boolean {
  return Object.hasOwn(PROVIDER_LEVELS, providerId);
}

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
 * - 智谱 GLM：只有 `reasoning_effort` 三档；
 * - Moonshot：K2.x 的 `thinking` 关闭，K3 的 `reasoning_effort` 档位；
 * - MiniMax：`thinking` 关闭 + `reasoning_effort`；
 * - NVIDIA NIM：`chat_template_kwargs.enable_thinking` 关闭，强度走 `reasoning_effort`；
 * - MiMo：`thinking` 关闭 + `reasoning_effort`（只认 low/medium/high）；
 * - OpenCode Go：网关接受 `reasoning_effort` 全部档位，关闭映射成 `none`。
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

const QWEN_THINKING_BUDGET: Readonly<Record<AnswerReasoningLevel, number>> = {
  off: 0,
  minimal: 4096,
  low: 4096,
  medium: 16384,
  high: 65536,
  xhigh: 65536,
  max: 65536,
};
