/**
 * 共享配置的读-改-写：桌面与 CLI 写同一个 `config.json`，
 * 每次更新都必须基于磁盘上的最新内容，否则后写的一方会覆盖别人的段。
 */
import { rm } from "node:fs/promises";
import type { ClientConfig } from "./contracts";
import { withFileLock } from "./fileLock";
import { readClientConfig, writeClientConfig } from "./store";

const queues = new Map<string, Promise<unknown>>();

/** 串行执行 `update`；返回写回后的配置，`update` 返回 null 表示删除文件。 */
export function updateClientConfig(
  filePath: string,
  update: (current: ClientConfig | null) => ClientConfig | null,
): Promise<ClientConfig | null> {
  const previous = queues.get(filePath) ?? Promise.resolve();
  const next = previous.then(() => applyUpdate(filePath, update));
  // 队列只用于排序；某次失败不能阻塞后续写入，错误仍原样抛给本次调用方。
  queues.set(
    filePath,
    next.catch(() => undefined),
  );
  return next;
}

async function applyUpdate(
  filePath: string,
  update: (current: ClientConfig | null) => ClientConfig | null,
): Promise<ClientConfig | null> {
  // 进程内队列只排序本进程；桌面与 CLI 同时写时靠文件锁串行，
  // 否则双方都基于旧快照回写，会丢掉对方刚写入的设置段。
  return withFileLock(filePath, async () => {
    const current = await readClientConfig(filePath);
    const updated = update(current);
    if (updated === null) {
      await rm(filePath, { force: true });
      return null;
    }
    await writeClientConfig(filePath, updated);
    return updated;
  });
}
