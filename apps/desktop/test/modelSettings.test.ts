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
    expect(await store.snapshot()).toMatchObject({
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

    expect(await store.snapshot()).toMatchObject({ providerId: "deepseek" });
    expect(credentials.key("deepseek")).toBe("deepseek-key");
    const shared = JSON.parse(await readFile(paths.configPath, "utf8"));
    expect(shared.model.local.providerId).toBe("deepseek");
  });

  it("stores the key under the provider inferred from the endpoint", async () => {
    // 旧载荷可能不带 providerId；Key 的 account 必须和写盘后的模型身份一致。
    const paths = await createPaths();
    const credentials = createCredentials();
    const store = createStore(paths, credentials);

    await store.save({
      source: "local",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      apiKey: "deepseek-key",
    });

    expect(credentials.key("deepseek")).toBe("deepseek-key");
    expect(credentials.key("custom")).toBeNull();
    await expect(store.revealApiKey()).resolves.toBe("deepseek-key");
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
    expect((await store.snapshot()).providerId).toBe("custom");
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

  it("stores reasoning per model and keeps answer providerOptions", async () => {
    const paths = await createPaths();
    await mkdir(path.dirname(paths.configPath), { recursive: true });
    await writeFile(
      paths.configPath,
      JSON.stringify({
        version: 1,
        model: {
          source: "local",
          providerId: "openai",
          local: { baseUrl: "https://api.openai.com/v1", chatModel: "gpt-5" },
        },
        answer: {
          reasoning: "high",
          providerOptions: { thinking: { type: "enabled" } },
        },
      }),
    );
    const store = createStore(paths, createCredentials());

    await store.init();

    // 答题固定 low，不再从配置读取档位；旧 answer.reasoning 被忽略。
    expect((await store.snapshot()).reasoning).toBeUndefined();
    expect((await store.snapshot()).answerProviderOptions).toEqual({
      thinking: { type: "enabled" },
    });
    await store.save({
      source: "local",
      providerId: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-5",
      reasoning: "off",
    });
    const raw = JSON.parse(await readFile(paths.configPath, "utf8"));
    expect(raw.model.reasoning).toEqual({ "openai/gpt-5": "off" });
    expect(raw.answer).toEqual({ providerOptions: { thinking: { type: "enabled" } } });

    // 再次保存时不带档位：只清当前模型的键，手工 providerOptions 必须保留。
    await store.save({
      source: "local",
      providerId: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-5",
    });
    const cleared = JSON.parse(await readFile(paths.configPath, "utf8"));
    expect(cleared.model).not.toHaveProperty("reasoning");
    expect(cleared.answer).toEqual({ providerOptions: { thinking: { type: "enabled" } } });
  });

  it("keeps a separate level per model on the same endpoint", async () => {
    const paths = await createPaths();
    const store = createStore(paths, createCredentials());

    await store.save({
      source: "local",
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      reasoning: "low",
    });
    await store.save({
      source: "local",
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-reasoner",
      reasoning: "high",
    });

    expect((await store.snapshot()).reasoning).toBe("high");
    const raw = JSON.parse(await readFile(paths.configPath, "utf8"));
    expect(raw.model.reasoning).toEqual({
      "deepseek/deepseek-chat": "low",
      "deepseek/deepseek-reasoner": "high",
    });

    await store.save({
      source: "local",
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
    });
    // 清掉当前模型自己的键，不影响同一端点的另一个模型。
    expect((await store.snapshot()).reasoning).toBeUndefined();
    const afterClear = JSON.parse(await readFile(paths.configPath, "utf8"));
    expect(afterClear.model.reasoning).toEqual({ "deepseek/deepseek-reasoner": "high" });
  });

  it("does not store a level the provider does not support and keeps other models", async () => {
    const paths = await createPaths();
    const store = createStore(paths, createCredentials());
    await store.save({
      source: "local",
      providerId: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-5",
      reasoning: "off",
    });
    await store.save({
      source: "local",
      providerId: "zhipu",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      model: "glm-5",
      reasoning: "off",
    });

    const raw = JSON.parse(await readFile(paths.configPath, "utf8"));
    // 智谱不认 off：只丢弃这一条，OpenAI 的档位原样保留。
    expect(raw.model.reasoning).toEqual({ "openai/gpt-5": "off" });
    expect((await store.snapshot()).reasoning).toBeUndefined();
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

    expect(await store.snapshot()).toMatchObject({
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
    const persisted = JSON.parse(await readFile(paths.configPath, "utf8"));
    expect(persisted.model.saved ?? []).toEqual([]);
    expect(await store.snapshot()).toMatchObject({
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

    expect(await store.snapshot()).toMatchObject({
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

  it("drops the previous answer model when saving another provider", async () => {
    // answerModel 属于端点：换厂商后旧 ID 在新端点上通常不存在，不能跟着搬过去。
    const paths = await createPaths();
    const store = createStore(paths, createCredentials());

    await store.save({
      source: "local",
      providerId: "qwen",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "qwen-max",
      answerModel: "qwen-vl",
    });
    await store.save({
      source: "local",
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
    });

    expect((await store.snapshot()).answerModel).toBeUndefined();
    const saved = JSON.parse(await readFile(paths.configPath, "utf8"));
    expect(saved.model.saved).toEqual([
      {
        providerId: "qwen",
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        chatModel: "qwen-max",
        answerModel: "qwen-vl",
      },
    ]);
  });

  it("activates a saved provider by identity and keeps the others saved", async () => {
    const paths = await createPaths();
    await writeConfig(paths, {
      version: 1,
      model: {
        source: "local",
        local: {
          providerId: "qwen",
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          chatModel: "qwen-max",
        },
        saved: [
          {
            providerId: "deepseek",
            baseUrl: "https://api.deepseek.com/v1",
            chatModel: "deepseek-chat",
            answerModel: "deepseek-vl",
          },
        ],
      },
    });
    const credentials = createCredentials({ deepseek: "deepseek-key" });
    const store = createStore(paths, credentials);
    await store.init();

    await store.activateSaved({
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1/",
    });

    // 切回时端点、模型与答题模型都来自目标条目，不拿当前表单拼一份新的。
    expect(await store.snapshot()).toMatchObject({
      source: "local",
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      answerModel: "deepseek-vl",
      saved: [
        {
          providerId: "qwen",
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          model: "qwen-max",
        },
      ],
    });
    await expect(store.revealApiKey()).resolves.toBe("deepseek-key");
  });

  it("rejects activating a saved provider that is not on disk", async () => {
    const paths = await createPaths();
    const store = createStore(paths, createCredentials());

    await expect(
      store.activateSaved({ providerId: "deepseek", baseUrl: "https://api.deepseek.com/v1" }),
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

  it("reads the shared file on every snapshot instead of caching the startup value", async () => {
    // 桌面与 CLI 共用同一份 config.json：CLI 改完，桌面下一次读取必须看到。
    const paths = await createPaths();
    await writeSharedLocal(paths);
    const store = createStore(paths, createCredentials());
    await expect(store.snapshot()).resolves.toMatchObject({ model: "qwen" });

    await writeConfig(paths, {
      version: 1,
      model: {
        source: "local",
        local: { baseUrl: "http://127.0.0.1:5678/v1", chatModel: "llama" },
      },
    });

    await expect(store.snapshot()).resolves.toMatchObject({
      baseUrl: "http://127.0.0.1:5678/v1",
      model: "llama",
    });
  });

  it("rejects a corrupt shared file instead of silently falling back to cloud", async () => {
    const paths = await createPaths();
    await mkdir(path.dirname(paths.configPath), { recursive: true });
    await writeFile(paths.configPath, "{not-json");
    // 旧配置也在：不能因为新文件损坏就把它当成「没有配置」而重新迁移覆盖。
    await writeLegacy(paths);
    const store = createStore(paths, createCredentials());

    await expect(store.snapshot()).rejects.toThrow("不是合法 JSON");
    await expect(readFile(paths.configPath, "utf8")).resolves.toBe("{not-json");
    await expect(access(paths.legacyPath)).resolves.toBeUndefined();
  });

  it("merges a save onto the latest file written by another client", async () => {
    const paths = await createPaths();
    const deepseek = {
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      chatModel: "deepseek-chat",
    };
    const qwen = {
      providerId: "qwen",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      chatModel: "qwen-max",
    };
    const moonshot = {
      providerId: "moonshot",
      baseUrl: "https://api.moonshot.cn/v1",
      chatModel: "kimi-k2",
    };
    const tts = configWithEverySection().tts;
    await writeConfig(paths, {
      version: 1,
      model: { source: "local", local: deepseek, saved: [qwen] },
      tts,
    });
    const store = createStore(paths, createCredentials());
    // 模拟桌面还停在旧表单时，CLI 又切到了 moonshot。
    await writeConfig(paths, {
      version: 1,
      model: { source: "local", local: moonshot, saved: [deepseek, qwen] },
      tts,
    });

    await store.save({
      source: "local",
      providerId: "custom",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "local-model",
    });

    const saved = JSON.parse(await readFile(paths.configPath, "utf8"));
    expect(saved.model.local).toMatchObject({
      providerId: "custom",
      baseUrl: "http://127.0.0.1:1234/v1",
      chatModel: "local-model",
    });
    // 旧当前项（moonshot）也要进 saved，且不能丢掉 CLI 已写入的两条。
    expect(saved.model.saved).toEqual(expect.arrayContaining([moonshot, deepseek, qwen]));
    expect(saved.tts).toEqual(tts);
  });

  it("reveals the key of the provider currently on disk", async () => {
    const paths = await createPaths();
    await writeConfig(paths, {
      version: 1,
      model: {
        source: "local",
        local: {
          providerId: "deepseek",
          baseUrl: "https://api.deepseek.com/v1",
          chatModel: "deepseek-chat",
        },
      },
    });
    const credentials = createCredentials({ deepseek: "deepseek-key", qwen: "qwen-key" });
    const store = createStore(paths, credentials);
    await expect(store.revealApiKey()).resolves.toBe("deepseek-key");

    // CLI 切到 qwen 后，桌面不能继续读 deepseek 的 Key。
    await writeConfig(paths, {
      version: 1,
      model: {
        source: "local",
        local: {
          providerId: "qwen",
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          chatModel: "qwen-max",
        },
      },
    });
    await expect(store.revealApiKey()).resolves.toBe("qwen-key");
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

    expect(await store.snapshot()).toEqual({ source: "cloud", baseUrl: "", model: "" });
    expect(credentials.key("custom")).toBeNull();
    await expect(access(paths.configPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(paths.secretPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(paths.legacyPath)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
