import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 旧版 safeStorage 密钥文件的契约。
 *
 * 这个模块只服务于启动时的一次性迁移，但它决定两件事：加密不可用时必须
 * fail-closed（宁可让迁移失败、保留旧文件，也不能写明文或返回假 Key），
 * 以及读坏文件时不能连累启动、不能顺手删掉用户的现场。
 */

const electron = vi.hoisted(() => ({ available: true }));

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => electron.available,
    encryptString: (value: Buffer) =>
      Buffer.from(value.toString("utf8").split("").reverse().join("")),
    decryptString: (value: Buffer) => value.toString("utf8").split("").reverse().join(""),
  },
}));

import { decryptLegacyApiKey, ModelSecretStore } from "../src/main/conversation/modelSecret";

const PLAINTEXT_KEY = "sk-live-plaintext-must-not-touch-disk";

describe("modelSecret", () => {
  let dir: string;
  let secretPath: string;

  beforeEach(async () => {
    electron.available = true;
    dir = await mkdtemp(path.join(tmpdir(), "answra-model-secret-"));
    secretPath = path.join(dir, "nested", "conversation-model-key.json");
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  function createStore(): ModelSecretStore {
    return new ModelSecretStore(secretPath);
  }

  it("writes only ciphertext, never the plaintext key", async () => {
    const store = createStore();

    await store.save(PLAINTEXT_KEY);

    const raw = await readFile(secretPath, "utf8");
    const stored = (JSON.parse(raw) as { encryptedKey: string }).encryptedKey;
    expect(raw).not.toContain(PLAINTEXT_KEY);
    expect(stored).not.toBe(Buffer.from(PLAINTEXT_KEY, "utf8").toString("base64"));
    expect(store.encryptedKey()).toBe(stored);
  });

  it.skipIf(process.platform === "win32")(
    "keeps secret files unreadable by group and others on posix",
    async () => {
      const store = createStore();

      await store.save(PLAINTEXT_KEY);

      const mode = (await stat(secretPath)).mode & 0o777;
      expect(mode).toBe(0o600);
    },
  );

  it("removes the file when saved with no key, and stays idempotent", async () => {
    const store = createStore();
    await store.save(PLAINTEXT_KEY);

    await store.save(undefined);
    await store.save(undefined);

    await expect(stat(secretPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(store.encryptedKey()).toBeUndefined();
  });

  it("round-trips an imported ciphertext and reveals the original key", async () => {
    const store = createStore();
    const encrypted = Buffer.from(PLAINTEXT_KEY.split("").reverse().join("")).toString("base64");

    await store.importEncryptedKey(encrypted);

    await expect(store.reveal()).resolves.toBe(PLAINTEXT_KEY);
  });

  it("does not rewrite an imported ciphertext that is already stored", async () => {
    const store = createStore();
    const encrypted = Buffer.from("ciphertext-a").toString("base64");
    await store.importEncryptedKey(encrypted);
    await writeFile(secretPath, "sentinel", "utf8");

    await store.importEncryptedKey(encrypted);

    await expect(readFile(secretPath, "utf8")).resolves.toBe("sentinel");
  });

  it("ignores an empty import instead of creating a file", async () => {
    const store = createStore();

    await store.importEncryptedKey(undefined);

    await expect(stat(secretPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("tolerates a corrupt cache without throwing or deleting it", async () => {
    await mkdir(path.dirname(secretPath), { recursive: true });
    await writeFile(secretPath, "{not json", "utf8");
    const store = createStore();

    await expect(store.init()).resolves.toBeUndefined();

    expect(store.encryptedKey()).toBeUndefined();
    await expect(readFile(secretPath, "utf8")).resolves.toBe("{not json");
  });

  it("ignores a well-formed file whose key field is not a string", async () => {
    await mkdir(path.dirname(secretPath), { recursive: true });
    await writeFile(secretPath, JSON.stringify({ encryptedKey: 42 }), "utf8");
    const store = createStore();

    await store.init();

    expect(store.encryptedKey()).toBeUndefined();
  });

  it("loads the file once, so a later edit does not silently replace the key", async () => {
    const store = createStore();
    await store.save("first-key");
    await store.init();
    await writeFile(secretPath, JSON.stringify({ encryptedKey: "second" }), "utf8");

    await store.init();

    expect(store.encryptedKey()).not.toBe("second");
  });

  it("fails closed when encryption is unavailable", async () => {
    const store = createStore();
    await store.save(PLAINTEXT_KEY);
    const storedCiphertext = store.encryptedKey();
    expect(storedCiphertext).toBeTypeOf("string");
    electron.available = false;

    await expect(store.save("another-key")).rejects.toThrow("系统安全存储不可用");
    await expect(store.reveal()).rejects.toThrow("系统安全存储不可用");
    expect(() => decryptLegacyApiKey(storedCiphertext ?? "")).toThrow("系统安全存储不可用");

    const raw = await readFile(secretPath, "utf8");
    expect(raw).not.toContain("another-key");
  });
});
