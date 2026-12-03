import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ModelCredentialStore } from "@answra/credentials";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: Buffer) =>
      Buffer.from(value.toString("utf8").split("").reverse().join("")),
    decryptString: (value: Buffer) => value.toString("utf8").split("").reverse().join(""),
  },
}));

import {
  ModelSettingsStore,
  type ModelSettingsStorePaths,
} from "../src/main/conversation/modelSettings";

const temporaryDirs: string[] = [];

async function createPaths(): Promise<ModelSettingsStorePaths> {
  const root = await mkdtemp(path.join(tmpdir(), "answra-model-settings-"));
  temporaryDirs.push(root);
  return {
    configPath: path.join(root, "shared", "config.json"),
    legacyPath: path.join(root, "userdata", "conversation-model.json"),
    secretPath: path.join(root, "userdata", "conversation-model-key.json"),
  };
}

/** 每个 provider 一个 account，和真实 keychain 的 `model-api-key:<id>` 结构一致。 */
interface CredentialHarness {
  readonly createCredential: (providerId: string) => ModelCredentialStore;
  readonly legacyCredential: ModelCredentialStore;
  key(providerId: string): string | null;
  rejectWrites(): void;
}

function createCredentials(initial: Record<string, string> = {}): CredentialHarness {
  const keys = new Map(Object.entries(initial));
  let failure: Error | null = null;
  const storeOf = (providerId: string): ModelCredentialStore => ({
    read: async () => keys.get(providerId) ?? null,
    write: async (value: string) => {
      if (failure !== null) throw failure;
      keys.set(providerId, value);
    },
    clear: async () => {
      keys.delete(providerId);
    },
  });
  return {
    createCredential: storeOf,
    legacyCredential: storeOf("legacy"),
    key: (providerId) => keys.get(providerId) ?? null,
    rejectWrites: () => {
      failure = new Error("keychain unavailable");
    },
  };
}

function createStore(
  paths: ModelSettingsStorePaths,
  credentials: CredentialHarness,
): ModelSettingsStore {
  return new ModelSettingsStore(paths, {
    createCredential: credentials.createCredential,
    legacyCredential: credentials.legacyCredential,
  });
}

function legacyKey(value: string): string {
  return Buffer.from(value.split("").reverse().join("")).toString("base64");
}

async function writeLegacy(paths: ModelSettingsStorePaths): Promise<void> {
  await mkdir(path.dirname(paths.legacyPath), { recursive: true });
  await writeFile(
    paths.legacyPath,
    JSON.stringify({
      source: "local",
      baseUrl: "http://127.0.0.1:1234/v1/",
      model: "legacy-model",
      answerModel: "legacy-answer",
      encryptedKey: legacyKey("legacy-key"),
    }),
  );
}

async function writeLegacySecret(paths: ModelSettingsStorePaths, apiKey: string): Promise<void> {
  await mkdir(path.dirname(paths.secretPath), { recursive: true });
  await writeFile(paths.secretPath, JSON.stringify({ encryptedKey: legacyKey(apiKey) }));
}

async function writeSharedLocal(paths: ModelSettingsStorePaths, extra: object = {}): Promise<void> {
  await mkdir(path.dirname(paths.configPath), { recursive: true });
  await writeFile(
    paths.configPath,
    JSON.stringify({
      version: 1,
      model: {
        source: "local",
        local: { baseUrl: "http://127.0.0.1:1234/v1", chatModel: "qwen", ...extra },
      },
    }),
  );
}

/** 桌面完整配置：语音与答题段都配好了，模型段是默认值。 */
function configWithEverySection() {
  return {
    version: 1,
    model: { source: "cloud", local: { baseUrl: "", chatModel: "" } },
    answer: { providerOptions: { thinking: { type: "enabled" } } },
    tts: {
      provider: {
        id: "minimax",
        label: "MiniMax",
        protocol: "minimax-native",
        baseUrl: "https://api.minimax.chat/v1",
        model: "speech-01",
        voice: "female-shaonv",
      },
    },
    asr: {
      provider: {
        id: "mimo",
        label: "MiMo",
        protocol: "mimo-chat-audio",
        baseUrl: "https://api.xiaomimimo.com/v1",
        model: "mimo-audio",
      },
    },
  };
}

async function writeConfig(paths: ModelSettingsStorePaths, config: object): Promise<void> {
  await mkdir(path.dirname(paths.configPath), { recursive: true });
  await writeFile(paths.configPath, JSON.stringify(config));
}

afterEach(async () => {
  await Promise.all(
    temporaryDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("ModelSettingsStore", () => {
  it("writes non-secret model settings to the shared file and the key to the keychain", async () => {
    const paths = await createPaths();
    const credentials = createCredentials();
    const store = createStore(paths, credentials);

    await store.save({
      source: "local",
      baseUrl: "http://127.0.0.1:1234/v1/",
      model: "qwen",
      answerModel: "qwen-vl",
      apiKey: "secret-key",
    });

    await expect(store.revealApiKey()).resolves.toBe("secret-key");
    expect(credentials.key("custom")).toBe("secret-key");
    expect(store.read()).toMatchObject({
      source: "local",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "qwen",
      answerModel: "qwen-vl",
    });
    const shared = await readFile(paths.configPath, "utf8");
    expect(JSON.parse(shared)).toEqual({
      version: 1,
      model: {
        source: "local",
        local: {
          baseUrl: "http://127.0.0.1:1234/v1",
          chatModel: "qwen",
          answerModel: "qwen-vl",
        },
      },
    });
    expect(shared).not.toContain("secret-key");
    await expect(access(paths.secretPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("stores the catalog provider id next to the endpoint", async () => {
    const paths = await createPaths();
    const credentials = createCredentials();
    const store = createStore(paths, credentials);

    await store.save({
      source: "local",
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      apiKey: "deepseek-key",
    });

    expect(store.read()).toMatchObject({ providerId: "deepseek" });
    expect(credentials.key("deepseek")).toBe("deepseek-key");
    const shared = JSON.parse(await readFile(paths.configPath, "utf8"));
    expect(shared.model.local.providerId).toBe("deepseek");
  });

  it("folds an unknown provider id into custom and keeps it on disk", async () => {
    const paths = await createPaths();
    const credentials = createCredentials();
    const store = createStore(paths, credentials);

    await store.save({
      source: "local",
      providerId: "not-in-catalog",
      baseUrl: "https://example.com/v1",
      model: "x",
      apiKey: "k",
    });

    // 显式 custom 会落盘：否则重新读盘时会按端点再反查一遍。
    expect(store.read().providerId).toBe("custom");
    expect(credentials.key("custom")).toBe("k");
    const saved = JSON.parse(await readFile(paths.configPath, "utf8"));
    expect(saved.model.local.providerId).toBe("custom");
  });

  it("isolates keys per provider and keeps the previous one on switch", async () => {
    const paths = await createPaths();
    const credentials = createCredentials();
    const store = createStore(paths, credentials);

    await store.save({
      source: "local",
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      apiKey: "deepseek-key",
    });
    await store.save({
      source: "local",
      providerId: "moonshot",
      baseUrl: "https://api.moonshot.cn/v1",
      model: "kimi-k2",
      apiKey: "moonshot-key",
    });

    // 切走不删旧 Key：多厂商列表要能随时切回来，不用重填。
    expect(credentials.key("deepseek")).toBe("deepseek-key");
    expect(credentials.key("moonshot")).toBe("moonshot-key");
    await expect(store.revealApiKey()).resolves.toBe("moonshot-key");
  });

  it("does not reuse the previous provider key when the new one is saved without a key", async () => {
    const paths = await createPaths();
    const credentials = createCredentials({ deepseek: "deepseek-key" });
    const store = createStore(paths, credentials);

    await store.save({
      source: "local",
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
    });
    await store.save({
      source: "local",
      providerId: "qwen",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "qwen-max",
    });

    // 旧 Key 属于 deepseek，不删也不再被当前 provider 读到。
    expect(credentials.key("deepseek")).toBe("deepseek-key");
    expect(credentials.key("qwen")).toBeNull();
    await expect(store.revealApiKey()).resolves.toBeNull();
  });

  it("loads answer reasoning and provider options and preserves both when saving from the UI", async () => {
    const paths = await createPaths();
    await mkdir(path.dirname(paths.configPath), { recursive: true });
    await writeFile(
      paths.configPath,
      JSON.stringify({
        version: 1,
        model: { source: "cloud", local: { baseUrl: "", chatModel: "" } },
        answer: {
          reasoning: "high",
          providerOptions: { thinking: { type: "enabled" } },
        },
      }),
    );
    const store = createStore(paths, createCredentials());

    await store.init();

    expect(store.read().answerReasoning).toBe("high");
    expect(store.read().answerProviderOptions).toEqual({ thinking: { type: "enabled" } });
    await store.save({
      source: "cloud",
      baseUrl: "",
      model: "",
      answerReasoning: "off",
    });
    const raw = JSON.parse(await readFile(paths.configPath, "utf8"));
    expect(raw.answer).toEqual({
      reasoning: "off",
      providerOptions: { thinking: { type: "enabled" } },
    });

    // 再次保存时不带档位：只清 reasoning，手工 providerOptions 必须保留。
    await store.save({ source: "cloud", baseUrl: "", model: "" });
    const cleared = JSON.parse(await readFile(paths.configPath, "utf8"));
    expect(cleared.answer).toEqual({ providerOptions: { thinking: { type: "enabled" } } });
  });

  it("keeps the shared local endpoint and key when switching to cloud", async () => {
    const paths = await createPaths();
    const credentials = createCredentials();
    const store = createStore(paths, credentials);
    await store.save({
      source: "local",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "qwen",
      answerModel: "qwen-vl",
      apiKey: "secret-key",
    });

    await store.save({ source: "cloud", baseUrl: "", model: "" });

    expect(store.read()).toMatchObject({
      source: "cloud",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "qwen",
      answerModel: "qwen-vl",
    });
    expect(credentials.key("custom")).toBe("secret-key");
    await expect(store.revealApiKey()).resolves.toBe("secret-key");
  });

  it("keeps an existing keychain key when local settings are saved without a new key", async () => {
    const paths = await createPaths();
    const credentials = createCredentials({ custom: "existing-key" });
    const store = createStore(paths, credentials);

    await store.save({
      source: "local",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "qwen",
    });

    expect(credentials.key("custom")).toBe("existing-key");
    await expect(store.revealApiKey()).resolves.toBe("existing-key");
  });

  it("replaces the previous custom endpoint instead of saving two that share one key", async () => {
    const paths = await createPaths();
    const store = createStore(paths, createCredentials());

    await store.save({
      source: "local",
      providerId: "custom",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "lm-studio-model",
    });
    await store.save({
      source: "local",
      providerId: "custom",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "llama3",
      apiKey: "ollama-key",
    });

    // 两个自定义端点共用 `model-api-key:custom`，并存只会切过去用错 Key。
    expect(store.readSaved()).toEqual([]);
    expect(store.read()).toMatchObject({
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "llama3",
    });
    await expect(store.revealApiKey()).resolves.toBe("ollama-key");
  });

  it("migrates the legacy desktop file into shared config and the keychain", async () => {
    const paths = await createPaths();
    await writeLegacy(paths);
    const credentials = createCredentials();
    const store = createStore(paths, credentials);

    await store.init();

    expect(store.read()).toMatchObject({
      source: "local",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "legacy-model",
      answerModel: "legacy-answer",
    });
    await expect(store.revealApiKey()).resolves.toBe("legacy-key");
    expect(credentials.key("custom")).toBe("legacy-key");
    await expect(readFile(paths.configPath, "utf8")).resolves.toContain(
      '"chatModel": "legacy-model"',
    );
    await expect(access(paths.legacyPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(paths.secretPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("migrates the old safeStorage key file into the current provider account", async () => {
    const paths = await createPaths();
    await writeLegacySecret(paths, "old-secret");
    const credentials = createCredentials();
    const store = createStore(paths, credentials);

    await store.init();

    await expect(store.revealApiKey()).resolves.toBe("old-secret");
    await expect(access(paths.secretPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("migrates the old single keychain account into the current provider", async () => {
    const paths = await createPaths();
    await writeSharedLocal(paths);
    const credentials = createCredentials({ legacy: "account-key" });
    const store = createStore(paths, credentials);

    await store.init();

    await expect(store.revealApiKey()).resolves.toBe("account-key");
    expect(credentials.key("custom")).toBe("account-key");
  });

  it("does not overwrite a provider key that is already saved", async () => {
    const paths = await createPaths();
    await writeSharedLocal(paths);
    const credentials = createCredentials({ custom: "current", legacy: "account-key" });
    const store = createStore(paths, credentials);

    await store.init();

    await expect(store.revealApiKey()).resolves.toBe("current");
  });

  it("preserves legacy files when the keychain migration fails", async () => {
    const paths = await createPaths();
    await writeLegacySecret(paths, "old-secret");
    const credentials = createCredentials();
    credentials.rejectWrites();
    const store = createStore(paths, credentials);

    await store.init();

    await expect(access(paths.secretPath)).resolves.toBeUndefined();
  });

  it("keeps the previous provider in saved when switching", async () => {
    // 多厂商切换：旧配置留在 saved，切回来不用重填；Key 仍各自留在 account 里。
    const paths = await createPaths();
    const credentials = createCredentials();
    const store = createStore(paths, credentials);

    await store.save({
      source: "local",
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      apiKey: "deepseek-key",
    });
    await store.save({
      source: "local",
      providerId: "qwen",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "qwen-max",
    });

    const saved = JSON.parse(await readFile(paths.configPath, "utf8"));
    expect(saved.model.local).toMatchObject({ providerId: "qwen", chatModel: "qwen-max" });
    expect(saved.model.saved).toEqual([
      {
        providerId: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        chatModel: "deepseek-chat",
      },
    ]);
  });

  it("activates a saved provider and takes over its answer model and key", async () => {
    const paths = await createPaths();
    const credentials = createCredentials();
    const store = createStore(paths, credentials);

    await store.save({
      source: "local",
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      answerModel: "deepseek-vl",
      apiKey: "deepseek-key",
    });
    await store.save({
      source: "local",
      providerId: "qwen",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "qwen-max",
    });

    await store.activateSaved({
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
    });

    expect(store.read()).toMatchObject({
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      answerModel: "deepseek-vl",
    });
    expect(store.readSaved()).toEqual([
      expect.objectContaining({ providerId: "qwen", chatModel: "qwen-max" }),
    ]);
    await expect(store.revealApiKey()).resolves.toBe("deepseek-key");
    const saved = JSON.parse(await readFile(paths.configPath, "utf8"));
    expect(saved.model.local.providerId).toBe("deepseek");
    expect(saved.model.saved).toHaveLength(1);
  });

  it("rejects activating a provider that is not in the saved list", async () => {
    const paths = await createPaths();
    const store = createStore(paths, createCredentials());

    await expect(
      store.activateSaved({ providerId: "moonshot", baseUrl: "https://api.moonshot.cn/v1" }),
    ).rejects.toThrow("未找到该模型配置");
  });

  it("keeps tts, asr and answer when saving model settings", async () => {
    // 三个设置域共用一个 config.json：改模型不能抹掉语音与答题配置。
    const paths = await createPaths();
    const original = configWithEverySection();
    await writeConfig(paths, original);
    const store = createStore(paths, createCredentials());
    await store.init();

    await store.save({
      source: "local",
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
    });

    const saved = JSON.parse(await readFile(paths.configPath, "utf8"));
    expect(saved.tts).toEqual(original.tts);
    expect(saved.asr).toEqual(original.asr);
    expect(saved.answer).toEqual(original.answer);
    expect(saved.model).toMatchObject({
      source: "local",
      local: {
        providerId: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        chatModel: "deepseek-chat",
      },
    });
  });

  it("keeps tts, asr and answer when clearing model settings", async () => {
    const paths = await createPaths();
    const original = configWithEverySection();
    await writeConfig(paths, original);
    const store = createStore(paths, createCredentials());
    await store.init();

    await store.clear();

    const saved = JSON.parse(await readFile(paths.configPath, "utf8"));
    expect(saved.tts).toEqual(original.tts);
    expect(saved.asr).toEqual(original.asr);
    expect(saved.answer).toEqual(original.answer);
    expect(saved.model).toEqual({ source: "cloud", local: { baseUrl: "", chatModel: "" } });
  });

  it("clears shared config, keychain, and legacy files", async () => {
    const paths = await createPaths();
    await writeLegacy(paths);
    const credentials = createCredentials();
    const store = createStore(paths, credentials);
    await store.save({
      source: "local",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "qwen",
      apiKey: "secret-key",
    });

    await store.clear();

    expect(store.read()).toEqual({ source: "cloud", baseUrl: "", model: "" });
    expect(credentials.key("custom")).toBeNull();
    await expect(access(paths.configPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(paths.secretPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(paths.legacyPath)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
