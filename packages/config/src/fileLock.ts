/**
 * 跨进程文件锁：桌面与 CLI 是不同进程，进程内队列挡不住彼此覆盖同一份配置。
 *
 * 只保护「读-改-写」；单独读取不加锁——写入走临时文件 + rename，读到的
 * 一定是一份完整快照。锁文件与目标文件同目录，随目标文件一起迁移/清理。
 */
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";

export const LOCK_RETRY_BASE_MS = 20;
export const LOCK_RETRY_MAX_MS = 200;
export const LOCK_TIMEOUT_MS = 3_000;
export const LOCK_STALE_MS = 10_000;

export interface FileLockOptions {
  /** 等锁总时长；超时抛错，调用方决定如何提示。 */
  readonly timeoutMs?: number;
  /** 超过该时长且持有进程已退出，视为崩溃残留。 */
  readonly staleMs?: number;
  /** 首次重试间隔，后续指数退避到 `LOCK_RETRY_MAX_MS`。 */
  readonly retryBaseMs?: number;
  /** 测试注入，避免依赖真实时钟。 */
  readonly now?: () => number;
}

interface LockRecord {
  readonly token: string;
  readonly pid: number;
  readonly startedAt: number;
}

export function fileLockPath(filePath: string): string {
  return `${filePath}.lock`;
}

/** 在锁内执行 `task`；无论成功、失败或抛错都会释放锁。 */
export async function withFileLock<T>(
  filePath: string,
  task: () => Promise<T>,
  options: FileLockOptions = {},
): Promise<T> {
  const lockPath = fileLockPath(filePath);
  const token = randomUUID();
  await acquire(lockPath, token, options);
  try {
    return await task();
  } finally {
    await release(lockPath, token);
  }
}

async function acquire(lockPath: string, token: string, options: FileLockOptions): Promise<void> {
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? LOCK_TIMEOUT_MS;
  const staleMs = options.staleMs ?? LOCK_STALE_MS;
  const retryBaseMs = options.retryBaseMs ?? LOCK_RETRY_BASE_MS;
  const deadline = now() + timeoutMs;
  let attempt = 0;
  // 首次写入时目录可能还不存在；`mkdir` 对已存在目录是幂等的。
  await mkdir(path.dirname(lockPath), { recursive: true, mode: 0o700 });
  for (;;) {
    if (await tryCreate(lockPath, token, now())) return;
    if (await removeIfStale(lockPath, staleMs, now)) continue;
    if (now() >= deadline) {
      throw new Error(`共享配置正被其他进程修改，请稍后重试：${lockPath}`);
    }
    await delay(Math.min(retryBaseMs * 2 ** attempt, LOCK_RETRY_MAX_MS));
    attempt += 1;
  }
}

async function tryCreate(lockPath: string, token: string, startedAt: number): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(lockPath, "wx", 0o600);
  } catch (error) {
    if (isCode(error, "EEXIST")) return false;
    throw error;
  }
  try {
    const record: LockRecord = { token, pid: process.pid, startedAt };
    await handle.writeFile(JSON.stringify(record), "utf8");
    return true;
  } finally {
    await handle.close();
  }
}

/**
 * 返回 true 表示锁已不存在或已被清理，调用方立刻重试；
 * 返回 false 表示仍被活进程持有，需要退避等待。
 */
async function removeIfStale(
  lockPath: string,
  staleMs: number,
  now: () => number,
): Promise<boolean> {
  let raw: string;
  let modifiedAt: number;
  try {
    const [content, info] = await Promise.all([readFile(lockPath, "utf8"), stat(lockPath)]);
    raw = content;
    modifiedAt = info.mtimeMs;
  } catch (error) {
    // 刚刚被释放：下一次 tryCreate 会成功。
    if (isCode(error, "ENOENT")) return true;
    return false;
  }
  const record = parseRecord(raw);
  const startedAt = record?.startedAt ?? modifiedAt;
  const age = now() - Math.min(startedAt, modifiedAt);
  if (age < staleMs) return false;
  // 持有者还活着就不抢锁：活进程写盘只需毫秒级，超时属于异常但不该被抢占。
  if (record !== null && isProcessAlive(record.pid)) return false;
  await rm(lockPath, { force: true });
  return true;
}

async function release(lockPath: string, token: string): Promise<void> {
  let raw: string;
  try {
    raw = await readFile(lockPath, "utf8");
  } catch {
    return;
  }
  const record = parseRecord(raw);
  // token 不匹配说明锁已过期并被别的进程重新获取，不能误删。
  if (record?.token !== token) return;
  await rm(lockPath, { force: true }).catch(() => undefined);
}

function parseRecord(raw: string): LockRecord | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Partial<LockRecord>;
    if (typeof record.token !== "string") return null;
    if (!Number.isSafeInteger(record.pid) || (record.pid ?? 0) <= 0) return null;
    if (typeof record.startedAt !== "number") return null;
    return { token: record.token, pid: record.pid as number, startedAt: record.startedAt };
  } catch {
    return null;
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM 表示进程存在但当前用户无权发信号，仍视为存活。
    return isCode(error, "EPERM");
  }
}

function isCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === code
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
