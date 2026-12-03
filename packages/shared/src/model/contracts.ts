/**
 * 模型设置与来源的共享契约。
 *
 * 与对话、语音等领域平级：模型是独立的一层能力，不应挂在对话域下。
 * 这里只放设置载荷与摘要，不含任何凭据。
 */
import type { AnswerReasoningLevel } from "./answerReasoning";

/** 本地来源已选中但没有端点时的统一失败文案；与登录失败一样属于正常引导，不是崩溃。 */
export const MODEL_REQUIRED_NOTICE = "请先在设置 → 模型中配置本地模型服务";

/** 本地来源缺端点时由 ModelRouter 抛出；渲染层按统一文案给出「配置本地模型」动作。 */
export function isModelRequiredError(error: unknown): boolean {
  const message =
    error instanceof Error ? error.message : typeof error === "string" ? error : String(error);
  return message.includes(MODEL_REQUIRED_NOTICE);
}

/**
 * 模型调用来源：`local` 走本机保存的自定义端点（OpenAI 兼容），`cloud` 走云端订阅。
 *
 * 这是显式切换，不是优先级兜底：选哪一路就只用哪一路。本地来源在开发态和
 * answer 打包版可选；full 打包版固定云端，避免绕过订阅。
 */
export type ModelSource = "local" | "cloud";

/** 保存给主进程的模型设置；`apiKey` 留空表示沿用该 provider 已保存的 Key。 */
export interface ModelSettings {
  source: ModelSource;
  /** 厂商目录 id；缺省或目录外表示自定义端点。 */
  providerId?: string;
  /** OpenAI 兼容地址，如 `http://127.0.0.1:1234/v1`。 */
  baseUrl: string;
  /** 对话模型 ID。 */
  model: string;
  /** 截图答题模型 ID；留空沿用 `model`。 */
  answerModel?: string;
  /** 截图答题推理强度；留空按 low 处理。 */
  answerReasoning?: AnswerReasoningLevel;
  /** 本地端点的 API Key；留空表示沿用已保存的值。 */
  apiKey?: string;
}

/** 渲染层可见的模型设置摘要（不含任何凭据）。 */
export interface ModelSettingsView {
  source: ModelSource;
  /** 是否允许选择本地来源（开发态或 answer 打包版为 true）。 */
  localAvailable: boolean;
  /** 厂商目录 id；`custom` 表示自定义端点。 */
  providerId: string;
  baseUrl: string;
  model: string;
  answerModel: string;
  /** 答题推理强度；缺省表示默认 low。 */
  answerReasoning?: AnswerReasoningLevel;
  /** 本地端点是否已配置可用。 */
  configured: boolean;
  /** 当前生效之外的其他已保存配置；不含 Key，按最近使用排序。 */
  saved: readonly SavedModelSummary[];
}

/** 已保存配置的摘要：只用于设置页展示与切换。 */
export interface SavedModelSummary {
  /** 厂商目录 id；`custom` 表示自定义端点。 */
  providerId: string;
  baseUrl: string;
  model: string;
}

/** 切换已保存配置的目标；身份由厂商与端点确定，不提交 Key。 */
export interface SavedModelTarget {
  providerId: string;
  baseUrl: string;
}
