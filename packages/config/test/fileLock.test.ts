import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fileLockPath, withFileLock } from "../src/fileLock";

const temporaryDirs: string[] = [];

async function lockTarget(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "answra-lock-"));
  temporaryDirs.push(dir);
  return path.join(dir, "config.json");
}

afterEach(async () => {
  await Promise.all(
    temporaryDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("shared config file lock", () => {
  it("serializes overlapping tasks on the same file", async () => {
    const target = await lockTarget();
    const events: string[] = [];
    // `withFileLock` 只保证互斥，不保证「先调用者先拿到锁」：抢锁前都要先
    // `await mkdir`，完成顺序由 IO 调度决定。这里用显式同步点把顺序定下来，
    // 让 `second` 确定性地去等待一把已被持有的锁，而不是赛跑去断言调用顺序。
    let markFirstEntered: () => void = () => undefined;
    const firstEntered = new Promise<void>((resolve) => {
      markFirstEntered = resolve;
    });

    const first = withFileLock(target, async () => {
      events.push("first:start");
      markFirstEntered();
      await new Promise((resolve) => setTimeout(resolve, 40));
      events.push("first:end");
    });
    await firstEntered;
    const second = withFileLock(target, async () => {
      events.push("second:start");
      events.push("second:end");
    });

    await Promise.all([first, second]);
    expect(events).toEqual(["first:start", "first:end", "second:start", "second:end"]);
  });

  it("releases the lock when the task throws", async () => {
    const target = await lockTarget();

    await expect(
      withFileLock(target, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    await expect(withFileLock(target, async () => "next")).resolves.toBe("next");
  });

  it("recovers a lock left by a dead process", async () => {
    const target = await lockTarget();
    // 不存在的 PID：锁内容已过期且没有活进程持有，应被清理后重试。
    await writeFile(
      fileLockPath(target),
      JSON.stringify({ token: "dead", pid: 999_999_999, startedAt: Date.now() - 60_000 }),
    );

    await expect(withFileLock(target, async () => "recovered")).resolves.toBe("recovered");
  });

  it("does not steal a lock held by a live process", async () => {
    const target = await lockTarget();
    await writeFile(
      fileLockPath(target),
      JSON.stringify({ token: "live", pid: process.pid, startedAt: Date.now() }),
    );

    await expect(
      withFileLock(target, async () => "never", { timeoutMs: 30, retryBaseMs: 5 }),
    ).rejects.toThrow("其他进程");
  });

  it("does not delete a lock whose token changed", async () => {
    const target = await lockTarget();
    let releaseFirst: () => void = () => undefined;
    const acquired = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const first = withFileLock(target, async () => {
      await acquired;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    // 模拟锁已经过期并被另一个进程接管：替换 token 后第一个任务的 finally 不能删它。
    await writeFile(
      fileLockPath(target),
      JSON.stringify({ token: "someone-else", pid: process.pid, startedAt: Date.now() }),
    );
    releaseFirst();
    await first;

    await expect(
      withFileLock(target, async () => "never", { timeoutMs: 30, retryBaseMs: 5 }),
    ).rejects.toThrow("其他进程");
  });
});
