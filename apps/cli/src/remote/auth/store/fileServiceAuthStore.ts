/** CLI 服务登录凭据的唯一持久化实现：<configDir>/cli/service-auth.json，0600 + 跨进程锁。 */
import { rm } from "node:fs/promises";
import path from "node:path";
import { resolveDefaultConfigDir } from "@answra/config";
import {
  ProtectedJsonParseError,
  readProtectedJson,
  writeProtectedJson,
} from "../../credentials/jsonFile";
import { type FileLockOptions, withAuthStoreLock } from "./authStoreLock";
import {
  parseServiceAuthRecord,
  type ServiceAuthRecord,
  type ServiceAuthStore,
} from "./serviceAuthStore";

const FILE_VERSION = 1;
const FILE_LABEL = "服务登录凭据";

interface ServiceAuthFile {
  readonly version: typeof FILE_VERSION;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: number;
  readonly account: string | null;
}

export interface FileServiceAuthStoreOptions {
  readonly filePath?: string;
  readonly lockPath?: string;
  readonly lock?: FileLockOptions;
}

export function createFileServiceAuthStore(
  options: FileServiceAuthStoreOptions = {},
): ServiceAuthStore {
  const filePath = options.filePath ?? defaultServiceAuthPath();
  const lockPath = options.lockPath ?? `${filePath}.lock`;
  return {
    async read() {
      let value: unknown | null;
      try {
        value = await readProtectedJson(filePath, FILE_LABEL);
      } catch (error) {
        // 损坏的凭据文件按未登录处理，并删除以免持续误读
        if (!(error instanceof ProtectedJsonParseError)) throw error;
        await removeQuietly(filePath);
        return null;
      }
      if (value === null) return null;
      try {
        return readRecord(value);
      } catch {
        // 记录结构或版本不匹配同样等价于文件损坏
        await removeQuietly(filePath);
        return null;
      }
    },
    async write(record) {
      const file: ServiceAuthFile = { version: FILE_VERSION, ...record };
      await writeProtectedJson(filePath, file, FILE_LABEL);
    },
    async clear() {
      await rm(filePath, { force: true });
    },
    withLock: (work) => withAuthStoreLock(lockPath, work, options.lock),
  };
}

export function defaultServiceAuthPath(): string {
  return path.join(resolveDefaultConfigDir(), "cli", "service-auth.json");
}

function readRecord(value: unknown): ServiceAuthRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("服务登录凭据文件格式无效。");
  }
  const record = value as Record<string, unknown>;
  if (record.version !== FILE_VERSION) throw new Error("服务登录凭据文件版本无效。");
  return parseServiceAuthRecord(record);
}

async function removeQuietly(filePath: string): Promise<void> {
  // 删除失败时下次读取仍会判为损坏并落到未登录，不影响登录流程
  await rm(filePath, { force: true }).catch(() => undefined);
}
