import {
  ASR_PROTOCOLS,
  ASR_PROVIDER_CATALOG,
  type AsrProtocol,
  type AsrProviderConfig,
  type AsrProviderDraft,
  type AsrProviderPreset,
} from "@answra/shared";

/** 设置表单状态；`apiKey` 只在渲染层内存中，由父级回填与保存。 */
export interface AsrProviderFormState {
  readonly id: string;
  readonly label: string;
  readonly protocol: AsrProtocol;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly presetId: string | null;
}

export const CUSTOM_PRESET_VALUE = "custom";
export const CUSTOM_PROVIDER_ID = "custom";
export const CUSTOM_PROVIDER_LABEL = "自定义";

/** 套用目录项会清空 Key：Key 属于具体厂商，换厂商后旧 Key 不适用。 */
export function applyPreset(
  preset: AsrProviderPreset,
  form?: AsrProviderFormState,
): AsrProviderFormState {
  if (form?.presetId === preset.id) return form;
  return {
    id: preset.id,
    label: preset.label,
    protocol: preset.protocol,
    baseUrl: preset.baseUrl,
    model: preset.model,
    apiKey: "",
    presetId: preset.id,
  };
}

export function blankProviderForm(): AsrProviderFormState {
  const first = ASR_PROVIDER_CATALOG[0];
  if (first === undefined) throw new Error("ASR 厂商目录为空");
  return applyPreset(first);
}

/** 切到自定义：保留端点/模型作为起点，但清空 Key 与目录身份。 */
export function selectCustom(form: AsrProviderFormState): AsrProviderFormState {
  if (form.presetId === null) return form;
  return {
    ...form,
    id: CUSTOM_PROVIDER_ID,
    label: CUSTOM_PROVIDER_LABEL,
    apiKey: "",
    presetId: null,
  };
}

/** 自定义模式切协议：只覆盖仍等于旧协议预设的端点与模型。 */
export function selectProtocol(
  form: AsrProviderFormState,
  protocol: AsrProtocol,
): AsrProviderFormState {
  const next = ASR_PROVIDER_CATALOG.find((preset) => preset.protocol === protocol);
  if (next === undefined) throw new Error(`没有协议 ${protocol} 的预设`);
  const previous = ASR_PROVIDER_CATALOG.find((preset) => preset.protocol === form.protocol);
  return {
    ...form,
    protocol,
    baseUrl: form.baseUrl === previous?.baseUrl ? next.baseUrl : form.baseUrl,
    model: form.model === previous?.model ? next.model : form.model,
    presetId: null,
  };
}

/** 已保存 provider 命中目录项时返回其 id。 */
export function matchPresetId(provider: AsrProviderConfig): string | null {
  const matched = ASR_PROVIDER_CATALOG.find(
    (preset) =>
      preset.protocol === provider.protocol &&
      preset.baseUrl === provider.baseUrl &&
      preset.model === provider.model,
  );
  return matched?.id ?? null;
}

export function formOfProvider(provider: AsrProviderConfig): AsrProviderFormState {
  return {
    id: provider.id,
    label: provider.label,
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    model: provider.model,
    apiKey: "",
    presetId: matchPresetId(provider),
  };
}

/** 表单 → 保存载荷；Key 留空时不带 `apiKey`，由 main 沿用已保存值。 */
export function draftOfForm(form: AsrProviderFormState): AsrProviderDraft {
  const apiKey = form.apiKey.trim();
  return {
    id: form.id.trim(),
    label: form.label.trim(),
    protocol: form.protocol,
    baseUrl: form.baseUrl.trim(),
    model: form.model.trim(),
    ...(apiKey === "" ? {} : { apiKey }),
  };
}

export { ASR_PROTOCOLS };
