/** `/provider` 的行模型：当前项、已保存项与目录中尚未配置的厂商；只做纯映射。 */
import {
  CHAT_PROVIDER_CATALOG,
  CUSTOM_CHAT_PROVIDER_ID,
  findChatProviderPreset,
  type SavedModelTarget,
} from "@answra/shared";
import type { ProviderPickerData } from "../panel";

/** 厂商列表的一行：当前生效、已保存待切换，或目录里尚未配置。 */
export type ProviderRow = {
  readonly providerId: string;
  /** 本机已知的 Key 状态；`undefined` 表示未知（远程目标或凭据库不可用）。 */
  readonly hasKey?: boolean;
} & (
  | {
      readonly kind: "current";
      readonly baseUrl: string;
      readonly model: string;
    }
  | {
      readonly kind: "saved";
      readonly baseUrl: string;
      readonly model: string;
    }
  | {
      readonly kind: "available";
      /** 目录端点；自定义厂商为空，由用户自己填。 */
      readonly baseUrl: string;
    }
);

/**
 * 当前项优先、已保存项其次，最后补齐目录里尚未配置的厂商与自定义入口。
 *
 * 已配置过的厂商不再重复出现在“未配置”段：同一 provider 只留一行，避免用户在
 * 两条相同厂商之间犹豫该选哪条。
 */
export function providerPickerRows(data: ProviderPickerData): readonly ProviderRow[] {
  const keyed = data.keyed === undefined ? undefined : new Set(data.keyed);
  const rows: ProviderRow[] = [];
  const configured = new Set<string>();
  if (data.current !== undefined) {
    rows.push({ kind: "current", ...data.current });
    configured.add(data.current.providerId);
  }
  for (const item of data.saved) {
    rows.push({ kind: "saved", ...item });
    configured.add(item.providerId);
  }
  for (const preset of CHAT_PROVIDER_CATALOG) {
    if (configured.has(preset.id)) continue;
    rows.push({ kind: "available", providerId: preset.id, baseUrl: preset.baseUrl });
  }
  if (!configured.has(CUSTOM_CHAT_PROVIDER_ID)) {
    rows.push({ kind: "available", providerId: CUSTOM_CHAT_PROVIDER_ID, baseUrl: "" });
  }
  if (keyed === undefined) return rows;
  return rows.map((row) => ({ ...row, hasKey: keyed.has(row.providerId) }));
}

export function providerLabel(providerId: string): string {
  const preset = findChatProviderPreset(providerId);
  if (preset !== undefined) return preset.label;
  return providerId === CUSTOM_CHAT_PROVIDER_ID ? "自定义端点" : providerId;
}

/** 可切换的行返回切换目标；当前项与未配置项不产生切换目标。 */
export function providerTargetOf(row: ProviderRow): SavedModelTarget | undefined {
  if (row.kind !== "saved") return undefined;
  return { providerId: row.providerId, baseUrl: row.baseUrl };
}

/** 未配置的行返回要打开的目录预设；当前项与已保存项不产生添加目标。 */
export function providerAddTargetOf(row: ProviderRow): string | undefined {
  return row.kind === "available" ? row.providerId : undefined;
}

export function providerIsCustom(providerId: string): boolean {
  return providerId === CUSTOM_CHAT_PROVIDER_ID;
}
