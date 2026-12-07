/** 登录响应解析：把网关 envelope 的 data 收窄成 token 对与账户展示字段。 */
import { RemoteAuthTransientError } from "./serviceAuthErrors";

const EXPIRY_SKEW_MS = 60_000;

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

/** 设备码批准响应：与 DesktopExchange 一致，使用 device_access_token / device_refresh_token。 */
export function readDeviceTokenPair(value: unknown, now: number): TokenPair {
  const record = asRecord(value, "设备码令牌响应");
  return buildTokenPair(
    requireString(record.device_access_token, "device_access_token"),
    requireString(record.device_refresh_token, "device_refresh_token"),
    requirePositiveNumber(record.expires_in, "expires_in"),
    now,
  );
}

/** 刷新响应：网关 /auth/refresh 返回 access_token / refresh_token。 */
export function readRefreshTokenPair(value: unknown, now: number): TokenPair {
  const record = asRecord(value, "令牌刷新响应");
  return buildTokenPair(
    requireString(record.access_token, "access_token"),
    requireString(record.refresh_token, "refresh_token"),
    requirePositiveNumber(record.expires_in, "expires_in"),
    now,
  );
}

/** 账户名只用于展示；字段缺失返回 null，不影响登录态。 */
export function readAccount(value: unknown): string | null {
  if (!isRecord(value)) return null;
  if (typeof value.email === "string" && value.email !== "") return value.email;
  if (typeof value.username === "string" && value.username !== "") return value.username;
  return null;
}

export function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new RemoteAuthTransientError(`登录服务返回的${label}格式无效。`);
  return value;
}

export function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value === "") {
    throw new RemoteAuthTransientError(`登录服务返回的 ${field} 无效。`);
  }
  return value;
}

export function requirePositiveNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new RemoteAuthTransientError(`登录服务返回的 ${field} 无效。`);
  }
  return value;
}

function buildTokenPair(
  accessToken: string,
  refreshToken: string,
  expiresInSeconds: number,
  now: number,
): TokenPair {
  return {
    accessToken,
    refreshToken,
    expiresAt: now + expiresInSeconds * 1000 - EXPIRY_SKEW_MS,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
