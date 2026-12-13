/**
 * 模型设置与来源的共享契约。
 *
 * 与对话、语音等领域平级：模型是独立的一层能力，不应挂在对话域下。
 * 这里只放设置载荷与摘要，不含任何凭据。
 */
import type { ReasoningLevel } from "./reasoning";

/** 本地来源已选中但没有端点时的统一失败文案；与登录失败一样属于正常引导，不是崩溃。 */
export const MODEL_REQUIRED_NOTICE = "请先在设置 → 模型中配置本地模型服务";

/** 切回已保存配置时目标已不存在；桌面与 CLI 共用同一文案。 */
export const SAVED_MODEL_NOT_FOUND = "未找到该模型配置，请重新填写并保存";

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
  /** 统一推理强度，聊天与答题共用；留空表示不发送参数、由厂商决定。 */
  reasoning?: ReasoningLevel;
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
  /** 统一推理强度；缺省表示不发送参数、由厂商决定。 */
  reasoning?: ReasoningLevel;
  /** 本地端点是否已配置可用。 */
  configured: boolean;
  /** 其它已保存的配置（不含当前生效这份），供厂商下拉直接切回；缺省视为没有。 */
  saved?: SavedModelSummary[];
}

/** 已保存配置的摘要：CLI 的模型切换列表使用，不含 Key。 */
export interface SavedModelSummary {
  /** 厂商目录 id；`custom` 表示自定义端点。 */
  providerId: string;
  baseUrl: string;
  model: string;
}

/** 替换已保存配置的目标；身份由厂商与端点确定，不提交 Key。 */
export interface SavedModelTarget {
  providerId: string;
  baseUrl: string;
}

/** 读取端点模型列表的入参：Key 只用于本次请求，不落盘、不进日志。 */
export interface ModelCatalogRequest {
  /** 完整端点地址，与模型设置里的 `baseUrl` 同形。 */
  baseUrl: string;
  /** 表单里当前可用的 Key；空串表示不带鉴权头。 */
  apiKey: string;
}

/** 端点返回的模型 ID 列表：已去空、去重并按字典序排序。 */
export interface ModelCatalogView {
  readonly models: readonly string[];
}
