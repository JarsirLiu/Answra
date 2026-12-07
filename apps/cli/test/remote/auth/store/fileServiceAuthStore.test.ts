import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FileLockOptions } from "../../../../src/remote/auth/store/authStoreLock";
import { createFileServiceAuthStore } from "../../../../src/remote/auth/store/fileServiceAuthStore";
import type { ServiceAuthRecord } from "../../../../src/remote/auth/store/serviceAuthStore";

const RECORD: ServiceAuthRecord = {
  accessToken: "access-1",
  refreshToken: "refresh-1",
  expiresAt: 1_800_000_000_000,
  account: "dev@example.com",
};

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("createFileServiceAuthStore", () => {
  it("round-trips the record through a 0600 versioned file", async () => {
    const { store, filePath } = await createHarness();
    await store.write(RECORD);

    await expect(store.read()).resolves.toEqual(RECORD);
    const raw = JSON.parse(await readFile(filePath, "utf8")) as Record<string, unknown>;
    expect(raw).toEqual({ version: 1, ...RECORD });
    if (process.platform !== "win32") {
      expect((await stat(filePath)).mode & 0o777).toBe(0o600);
    }
  });

  it("reports signed out when the file does not exist", async () => {
    const { store } = await createHarness();
    await expect(store.read()).resolves.toBeNull();
  });

  it("removes a corrupted file and reports signed out", async () => {
    const { store, filePath } = await createHarness();
    await writeFile(filePath, "{not-json", "utf8");

    await expect(store.read()).resolves.toBeNull();
    await expect(stat(filePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("removes a file whose version is unknown", async () => {
    const { store, filePath } = await createHarness();
    await writeFile(filePath, JSON.stringify({ version: 2, ...RECORD }), "utf8");

    await expect(store.read()).resolves.toBeNull();
    await expect(stat(filePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("serializes critical sections behind the lock file", async () => {
    const { store } = await createHarness();
    const events: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const first = store.withLock(async () => {
      events.push("first-start");
      await firstGate;
      events.push("first-end");
    });
    await vi.waitFor(() => expect(events).toEqual(["first-start"]));

    const second = store.withLock(async () => {
      events.push("second-start");
    });
    releaseFirst();
    await Promise.all([first, second]);

    expect(events).toEqual(["first-start", "first-end", "second-start"]);
  });

  it("reclaims a stale lock file", async () => {
    const { store, filePath } = await createHarness();
    const lockPath = `${filePath}.lock`;
    await store.withLock(async () => undefined);
    await writeFile(lockPath, JSON.stringify({ token: "stale", pid: 1 }), "utf8");
    const past = new Date(0);
    await utimes(lockPath, past, past);

    await expect(store.withLock(async () => "done")).resolves.toBe("done");
  });

  it("fails instead of waiting forever while a live lock is held", async () => {
    const { store, filePath } = await createHarness({
      lock: { retryMs: 5, timeoutMs: 50, staleMs: 60_000 },
    });
    const lockPath = `${filePath}.lock`;
    await store.withLock(async () => undefined);
    await writeFile(lockPath, JSON.stringify({ token: "live", pid: process.pid }), "utf8");

    await expect(store.withLock(async () => undefined)).rejects.toThrow(
      `等待登录凭据锁超时：${lockPath}`,
    );
  });
});

async function createHarness(options: { lock?: FileLockOptions } = {}): Promise<{
  store: ReturnType<typeof createFileServiceAuthStore>;
  filePath: string;
}> {
  const directory = await mkdtemp(path.join(tmpdir(), "answra-cli-auth-"));
  directories.push(directory);
  const filePath = path.join(directory, "cli", "service-auth.json");
  await mkdir(path.dirname(filePath), { recursive: true });
  return {
    filePath,
    store: createFileServiceAuthStore({
      filePath,
      ...(options.lock === undefined ? {} : { lock: options.lock }),
    }),
  };
}
