/**
 * 共享 ASR 配置：只保存非 secret 字段，Key 由 `@answra/credentials` 写 OS keychain。
 *
 * `mode` 默认 local；云端必须显式选择并配好 provider。缺省 `asr` 段即本地模式，
 * 不升 CLIENT_CONFIG_VERSION。
 */
import { isAsrProtocol, isAsrProviderId } from "@answra/shared";
import { normalizeBaseUrl } from "./baseUrl";
import type { ClientAsrConfig, ClientAsrProviderConfig } from "./contracts";

export function defaultClientAsrConfig(): ClientAsrConfig {
  return { provider: null };
}

/**
 * 只解析已知字段；缺失或不是对象时返回 undefined（保持旧配置兼容）。
 * 旧配置里可能残留 `mode` 字段，按未知字段忽略——本地/云端现在只由 provider 决定。
 */
export function parseClientAsrConfig(value: unknown): ClientAsrConfig | undefined {
  if (!isRecord(value)) return undefined;
  return { provider: parseProviderField(value.provider) };
}

function parseProviderField(value: unknown): ClientAsrProviderConfig | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw new Error("asr.provider 必须是对象或 null。");

  const id = readRequiredText(value.id, "asr.provider.id");
  if (!isAsrProviderId(id)) {
    throw new Error("asr.provider.id 只允许小写字母、数字与连字符，长度 1-32。");
  }
  if (!isAsrProtocol(value.protocol)) {
    throw new Error(`asr.provider.protocol 不受支持：${String(value.protocol)}。`);
  }

  return {
    id,
    label: readRequiredText(value.label, "asr.provider.label"),
    protocol: value.protocol,
    baseUrl: normalizeBaseUrl(
      readRequiredText(value.baseUrl, "asr.provider.baseUrl"),
      "ASR 端点地址",
    ),
    model: readRequiredText(value.model, "asr.provider.model"),
  };
}

function readRequiredText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${field} 不能为空。`);
  }
  return value.trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
