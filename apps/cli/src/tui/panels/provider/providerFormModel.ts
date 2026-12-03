/**
 * `/provider` 厂商表单的纯值对象与投影：字段顺序、校验、Key 更新意图与展示值。
 *
 * 目录厂商的 Base URL 由预置端点决定，表单只展示不可编辑；只有自定义厂商允许
 * 输入端点。这样保存时厂商身份始终由「目录 id + 预置端点」确定，不会因为改地址
 * 被反查成另一家。
 */
import { findChatProviderPreset, type SavedModelTarget } from "@answra/shared";

export type ProviderFormField = "baseUrl" | "chatModel" | "answerModel" | "apiKey";

export const PROVIDER_FORM_LABELS: Readonly<Record<ProviderFormField, string>> = {
  baseUrl: "Base URL",
  chatModel: "Chat 模型",
  answerModel: "Answer 模型",
  apiKey: "API Key",
};

/** 打开表单的三种来源：当前项、已保存项（编辑即切换）、目录里的未配置项。 */
export type ProviderFormRequest =
  | { readonly kind: "current" }
  | { readonly kind: "saved"; readonly target: SavedModelTarget }
  | { readonly kind: "new"; readonly providerId: string };

export interface ProviderFormData {
  readonly providerId: string;
  /** 展示用厂商名；由宿主投影，表单不查目录。 */
  readonly label: string;
  readonly baseUrl: string;
  readonly chatModel: string;
  readonly answerModel?: string;
  /** 已保存的 Key；只用于回填与掩码，不进入 transcript。 */
  readonly apiKey: string;
  readonly hasKey: boolean;
  /** 远程目标由 host 管理 Key，表单不显示 Key 行。 */
  readonly canEditKey: boolean;
  readonly apiKeyManagedRemotely?: boolean;
}

export interface ProviderFormValues {
  readonly baseUrl: string;
  readonly chatModel: string;
  readonly answerModel: string;
  readonly apiKey: string;
}

export type ProviderApiKeyUpdate =
  | { readonly kind: "keep" }
  | { readonly kind: "clear" }
  | { readonly kind: "set"; readonly value: string };

export interface ProviderSaveInput {
  readonly providerId: string;
  /** 自定义厂商提交的端点；目录厂商由宿主改用预置端点。 */
  readonly baseUrl: string;
  readonly chatModel: string;
  readonly answerModel?: string;
  readonly apiKey: ProviderApiKeyUpdate;
}

export function providerFormFields(data: ProviderFormData): readonly ProviderFormField[] {
  return ["baseUrl", "chatModel", "answerModel", ...(data.canEditKey ? (["apiKey"] as const) : [])];
}

/** 目录厂商的端点固定；自定义厂商才允许改。 */
export function providerBaseUrlLocked(data: ProviderFormData): boolean {
  return findChatProviderPreset(data.providerId) !== undefined;
}

export function providerFormFromData(data: ProviderFormData): ProviderFormValues {
  return {
    baseUrl: data.baseUrl,
    chatModel: data.chatModel,
    answerModel: data.answerModel ?? "",
    apiKey: data.apiKey,
  };
}

export function validateProviderForm(
  values: ProviderFormValues,
  data: ProviderFormData,
): string | undefined {
  if (!providerBaseUrlLocked(data) && values.baseUrl.trim() === "") return "请填写 Base URL。";
  if (values.chatModel.trim() === "") return "请填写 Chat 模型 ID。";
  return undefined;
}

export function providerSaveInput(
  values: ProviderFormValues,
  data: ProviderFormData,
): ProviderSaveInput {
  const preset = findChatProviderPreset(data.providerId);
  const answerModel = values.answerModel.trim();
  return {
    providerId: data.providerId,
    baseUrl: preset?.baseUrl ?? values.baseUrl.trim(),
    chatModel: values.chatModel.trim(),
    ...(answerModel === "" ? {} : { answerModel }),
    apiKey: providerApiKeyUpdate(values.apiKey, data.apiKey),
  };
}

export function providerApiKeyUpdate(value: string, original = ""): ProviderApiKeyUpdate {
  const text = value.trim();
  if (text === original.trim()) return { kind: "keep" };
  if (text === "" || text === "-") return { kind: "clear" };
  return { kind: "set", value: text };
}

export function displayProviderValue(
  field: ProviderFormField,
  values: ProviderFormValues,
  data: ProviderFormData,
  revealApiKey: boolean,
): string {
  switch (field) {
    case "baseUrl":
      return values.baseUrl === "" ? "(未配置)" : values.baseUrl;
    case "chatModel":
      return values.chatModel === "" ? "(未配置)" : values.chatModel;
    case "answerModel":
      return values.answerModel === "" ? "与 Chat 相同" : values.answerModel;
    case "apiKey": {
      if (data.hasKey && values.apiKey.trim() === "") return "已保存";
      const update = providerApiKeyUpdate(values.apiKey, data.apiKey);
      if (update.kind === "clear") return "将清除";
      if (update.kind === "set") {
        return `将更新 · ${revealApiKey ? update.value : maskApiKey(update.value)}`;
      }
      return data.hasKey ? "已保存" : "(未配置)";
    }
  }
}

export function providerFieldHint(field: ProviderFormField, data: ProviderFormData): string {
  switch (field) {
    case "baseUrl":
      return providerBaseUrlLocked(data)
        ? "端点由厂商决定，切换厂商请用 /provider"
        : "输入 Base URL，Enter 确认";
    case "chatModel":
      return "输入模型 ID，Enter 确认";
    case "answerModel":
      return "留空表示与 Chat 相同";
    case "apiKey":
      return data.hasKey ? "直接回车不修改；输入 - 清除" : "粘贴 API Key，Enter 保存";
  }
}

/** 配置面板只回显首尾少量字符，默认不把完整 key 写到终端。 */
export function maskApiKey(value: string): string {
  const text = value.trim();
  if (text === "") return "";
  if (text.length <= 8) return "••••";
  return `••••${text.slice(-4)}`;
}

/** 编辑态掩码保留原长度，确保光标位置与完整 key 一致。 */
export function maskApiKeyForInput(value: string): string {
  if (value.length === 0) return "";
  if (value.length <= 8) return "•".repeat(value.length);
  return `${"•".repeat(value.length - 4)}${value.slice(-4)}`;
}
