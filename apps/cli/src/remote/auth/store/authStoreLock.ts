/** 服务登录凭据的跨进程文件锁：O_EXCL 建锁、陈旧锁回收；只约束同一个凭据文件。 */
import { randomUUID } from "node:crypto";
import { type FileHandle, mkdir, open, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";

const DEFAULT_RETRY_MS = 100;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_STALE_MS = 30_000;

export interface FileLockOptions {
  readonly retryMs?: number;
  readonly timeoutMs?: number;
  readonly staleMs?: number;
}

export async function withAuthStoreLock<T>(
  lockPath: string,
  work: () => Promise<T>,
  options: FileLockOptions = {},
): Promise<T> {
  const release = await acquire(lockPath, options);
  try {
    return await work();
  } finally {
    await release();
  }
}

async function acquire(lockPath: string, options: FileLockOptions): Promise<() => Promise<void>> {
  const retryMs = options.retryMs ?? DEFAULT_RETRY_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
  await mkdir(path.dirname(lockPath), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const token = await createLockFile(lockPath);
    if (token !== null) return () => release(lockPath, token);
    if (Date.now() >= deadline) {
      throw new Error(`等待登录凭据锁超时：${lockPath}`);
    }
    if (await isStale(lockPath, staleMs)) {
      await rm(lockPath, { force: true });
      continue;
    }
    await delay(retryMs);
  }
}

async function createLockFile(lockPath: string): Promise<string | null> {
  const token = randomUUID();
  let handle: FileHandle;
  try {
    handle = await open(lockPath, "wx", 0o600);
  } catch (error) {
    if (isAlreadyExists(error)) return null;
    throw new Error(`无法创建登录凭据锁：${lockPath}`, { cause: error });
  }
  try {
    await handle.writeFile(JSON.stringify({ token, pid: process.pid, createdAt: Date.now() }));
  } finally {
    await handle.close();
  }
  return token;
}

async function release(lockPath: string, token: string): Promise<void> {
  // 释放是清理动作：锁被回收、内容损坏或删除失败都交给 staleMs 回收，
  // 不能让清理异常覆盖持锁工作的结果。
  const raw = await readFile(lockPath, "utf8").catch(() => null);
  if (raw === null) return;
  if (readLockToken(raw) !== token) return;
  await rm(lockPath, { force: true }).catch(() => undefined);
}

async function isStale(lockPath: string, staleMs: number): Promise<boolean> {
  try {
    const info = await stat(lockPath);
    return Date.now() - info.mtimeMs > staleMs;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

function readLockToken(raw: string): string | null {
  try {
    const value = JSON.parse(raw) as unknown;
    if (typeof value !== "object" || value === null) return null;
    const token = (value as { token?: unknown }).token;
    return typeof token === "string" ? token : null;
  } catch {
    return null;
  }
}

function isAlreadyExists(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === "EEXIST"
  );
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === "ENOENT"
  );
}
