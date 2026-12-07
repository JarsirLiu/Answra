/**
 * CLI 服务准入凭据端口；只有一份受保护文件实现，不回退到 OS keychain。
 * read/write/clear 各自原子；跨进程的读改写（刷新、重新登录）必须包在 withLock 内。
 */
export interface ServiceAuthRecord {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  account: string | null;
}

export interface ServiceAuthStore {
  read(): Promise<ServiceAuthRecord | null>;
  write(record: ServiceAuthRecord): Promise<void>;
  clear(): Promise<void>;
  withLock<T>(work: () => Promise<T>): Promise<T>;
}

export function parseServiceAuthRecord(value: unknown): ServiceAuthRecord {
  if (typeof value !== "object" || value === null) throw new Error("服务登录凭据格式无效。");
  const record = value as Record<string, unknown>;
  if (typeof record.accessToken !== "string" || record.accessToken === "") {
    throw new Error("服务登录凭据缺少 access token。");
  }
  if (typeof record.refreshToken !== "string" || record.refreshToken === "") {
    throw new Error("服务登录凭据缺少 refresh token。");
  }
  if (typeof record.expiresAt !== "number" || !Number.isFinite(record.expiresAt)) {
    throw new Error("服务登录凭据的过期时间无效。");
  }
  return {
    accessToken: record.accessToken,
    refreshToken: record.refreshToken,
    expiresAt: record.expiresAt,
    account: typeof record.account === "string" && record.account !== "" ? record.account : null,
  };
}
