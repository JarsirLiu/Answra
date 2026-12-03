/** `/provider` 的行模型与预设投影：只做纯映射，不读配置、不读凭据、不注册按键。 */
import {
  CHAT_PROVIDER_CATALOG,
  CUSTOM_CHAT_PROVIDER_ID,
  findChatProviderPreset,
  type SavedModelTarget,
} from "@answra/shared";
import type { ProviderPickerData } from "./panel";

/** 已保存厂商列表的一行：当前项、其它已保存项，或末尾的「添加厂商」。 */
export type ProviderRow =
  | {
      readonly kind: "current";
      readonly providerId: string;
      readonly baseUrl: string;
      readonly model: string;
    }
  | {
      readonly kind: "saved";
      readonly providerId: string;
      readonly baseUrl: string;
      readonly model: string;
    }
  | { readonly kind: "add" };

/** 预设列表的一行；`custom` 的 `baseUrl` 为空，由用户自己填。 */
export interface ProviderPresetRow {
  readonly providerId: string;
  readonly label: string;
  readonly baseUrl: string;
}

export function providerPickerRows(data: ProviderPickerData): readonly ProviderRow[] {
  const rows: ProviderRow[] = [];
  if (data.current !== undefined) rows.push({ kind: "current", ...data.current });
  for (const item of data.saved) rows.push({ kind: "saved", ...item });
  rows.push({ kind: "add" });
  return rows;
}

export function providerPresetRows(): readonly ProviderPresetRow[] {
  return [
    ...CHAT_PROVIDER_CATALOG.map((preset) => ({
      providerId: preset.id,
      label: preset.label,
      baseUrl: preset.baseUrl,
    })),
    { providerId: CUSTOM_CHAT_PROVIDER_ID, label: "自定义端点…", baseUrl: "" },
  ];
}

export function providerLabel(providerId: string): string {
  const preset = findChatProviderPreset(providerId);
  if (preset !== undefined) return preset.label;
  return providerId === CUSTOM_CHAT_PROVIDER_ID ? "自定义端点" : providerId;
}

/** 可切换的行返回切换目标；当前项与「添加厂商」不产生目标。 */
export function providerTargetOf(row: ProviderRow): SavedModelTarget | undefined {
  if (row.kind !== "saved") return undefined;
  return { providerId: row.providerId, baseUrl: row.baseUrl };
}
