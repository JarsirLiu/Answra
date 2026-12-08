/** 设置 →「模型」本地分支的表单状态；纯函数，不读盘、不发请求。 */
import {
  CHAT_PROVIDER_CATALOG,
  type ChatProviderPreset,
  CUSTOM_CHAT_PROVIDER_ID,
  type ModelSettings,
  type ModelSettingsView,
  type ModelSource,
  type ReasoningLevel,
  reasoningForProvider,
} from "@answra/shared";

export interface ModelProviderFormState {
  /** 目录 id 或 `custom`。 */
  readonly providerId: string;
  readonly baseUrl: string;
  readonly model: string;
  /** 统一推理强度；空字符串表示不指定，由厂商决定。 */
  readonly reasoning: ReasoningLevel | "";
  /** 只在渲染层内存中；保存后由主进程写 keychain。 */
  readonly apiKey: string;
}

export const CUSTOM_PROVIDER_LABEL = "自定义";

/**
 * 套用目录项：端点跟厂商走，模型、Key 与推理强度都属于具体模型，一律清空。
 *
 * 推理强度按「厂商 + 模型」存储；换厂商就是换存储键，把旧值带过去等于替目标模型
 * 猜一个用户没选过的强度，保存后还会覆盖它自己的记录。
 */
export function applyPreset(
  preset: ChatProviderPreset,
  form: ModelProviderFormState,
): ModelProviderFormState {
  if (form.providerId === preset.id) return form;
  return {
    providerId: preset.id,
    baseUrl: preset.baseUrl,
    model: "",
    reasoning: "",
    apiKey: "",
  };
}

/** 切到自定义：保留当前端点作为起点，清空 Key；推理强度同样回到默认。 */
export function selectCustom(form: ModelProviderFormState): ModelProviderFormState {
  if (form.providerId === CUSTOM_CHAT_PROVIDER_ID) return form;
  return {
    ...form,
    providerId: CUSTOM_CHAT_PROVIDER_ID,
    reasoning: "",
    apiKey: "",
  };
}

/** 模型 ID 变化后档位跟着回到默认：旧值属于上一个模型的键，不能写给新模型。 */
export function withModelId(form: ModelProviderFormState, model: string): ModelProviderFormState {
  if (form.model === model) return form;
  return { ...form, model, reasoning: "" };
}

export function formOfView(view: ModelSettingsView): ModelProviderFormState {
  return {
    providerId: view.providerId,
    baseUrl: view.baseUrl,
    model: view.model,
    reasoning: reasoningForProvider(view.providerId, view.reasoning) ?? "",
    apiKey: "",
  };
}

/** 首次打开、且尚未保存过本地配置时的默认表单：目录第一项。 */
export function blankForm(): ModelProviderFormState {
  const first = CHAT_PROVIDER_CATALOG[0];
  if (first === undefined)
    return {
      providerId: CUSTOM_CHAT_PROVIDER_ID,
      baseUrl: "",
      model: "",
      reasoning: "",
      apiKey: "",
    };
  return {
    providerId: first.id,
    baseUrl: first.baseUrl,
    model: "",
    reasoning: "",
    apiKey: "",
  };
}

/** 表单 → 保存载荷；Key 留空时不带 `apiKey`，由主进程沿用该 provider 已保存的值。 */
export function draftOfForm(form: ModelProviderFormState, source: ModelSource): ModelSettings {
  const apiKey = form.apiKey.trim();
  return {
    source,
    // 显式带上 `custom`：省略会让主进程按端点反查，把用户选的自定义端点
    // 认成目录厂商。
    providerId: form.providerId,
    baseUrl: form.baseUrl.trim(),
    model: form.model.trim(),
    ...(form.reasoning === "" ? {} : { reasoning: form.reasoning }),
    ...(apiKey === "" ? {} : { apiKey }),
  };
}
