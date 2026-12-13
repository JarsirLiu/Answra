import { beforeEach, describe, expect, it, vi } from "vitest";

const shared = vi.hoisted(() => ({
  cloudConfig: null as {
    chat: { baseUrl: string; model: string; auth?: "cloud" | "local" };
    answer: {
      baseUrl: string;
      model: string;
      auth?: "cloud" | "local";
      providerOptions?: Readonly<Record<string, unknown>>;
    };
  } | null,
  hasSession: true,
  accessToken: "cloud-token",
}));

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: Buffer) => Buffer.from(`enc:${value.toString("utf8")}`),
    decryptString: (value: Buffer) => value.toString("utf8").replace(/^enc:/, ""),
  },
}));

import { AUTH_REQUIRED_CODE, type ModelSettings } from "@answra/shared";
import {
  isLocalModelAvailable,
  ModelRouter,
  type ModelSettingsStorePort,
} from "../src/main/conversation/modelRouter";
import {
  defaultModelSettings,
  toView,
  validateModelSettings,
  validateSavedTarget,
} from "../src/main/conversation/modelSettings";

function createFakeStore(
  initial = defaultModelSettings(),
  apiKey: string | null = null,
): ModelSettingsStorePort & {
  current: () => ReturnType<typeof defaultModelSettings>;
} {
  let current = initial;
  return {
    current: () => current,
    init: vi.fn(async () => undefined),
    snapshot: vi.fn(async () => current),
    save: vi.fn(async (settings: ModelSettings) => {
      current = {
        source: settings.source,
        baseUrl: settings.baseUrl,
        model: settings.model,
        answerModel: settings.answerModel,
        ...(settings.reasoning === undefined ? {} : { reasoning: settings.reasoning }),
      };
    }),
    activateSaved: vi.fn(async () => undefined),
    clear: vi.fn(async () => {
      current = defaultModelSettings();
    }),
    revealApiKey: vi.fn(async () => apiKey),
  };
}

function createRouter(
  store: ModelSettingsStorePort,
  localAvailable = true,
  clientUserAgent = "Answra/0.1.0",
): ModelRouter {
  return new ModelRouter({
    store,
    localAvailable,
    clientUserAgent,
    cloud: {
      // 真实 AuthService 无会话时直接返回 null（与登录态绑定）。
      modelConfig: () => (shared.hasSession ? shared.cloudConfig : null),
      hasSession: () => shared.hasSession,
      accessToken: async () => shared.accessToken,
    },
  });
}

describe("model router source selection", () => {
  beforeEach(() => {
    shared.cloudConfig = {
      chat: { baseUrl: "https://cloud.example/v1", model: "cloud-model", auth: "cloud" },
      answer: { baseUrl: "https://cloud.example/v1", model: "cloud-model", auth: "cloud" },
    };
    shared.hasSession = true;
    shared.accessToken = "cloud-token";
  });

  it("resolves the local endpoint with the saved key and no login", async () => {
    const store = createFakeStore(
      {
        source: "local",
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "local-model",
        answerModel: "answer-model",
      },
      "local-key",
    );
    const router = createRouter(store);

    await expect(router.resolve()).resolves.toEqual({
      config: {
        chat: { baseUrl: "http://127.0.0.1:1234/v1", model: "local-model", auth: "local" },
        answer: {
          baseUrl: "http://127.0.0.1:1234/v1",
          model: "answer-model",
          auth: "local",
          providerOptions: { reasoningEffort: "low" },
        },
      },
      accessToken: "local-key",
    });
    await expect(router.canSend()).resolves.toBe(true);
  });

  it("adds the OpenCode Go session header to local endpoints", async () => {
    const store = createFakeStore(
      {
        source: "local",
        providerId: "opencode",
        baseUrl: "https://opencode.ai/inference/go/openai/v1",
        model: "kimi-k3",
      },
      "local-key",
    );
    const resolved = await createRouter(store).resolve();

    for (const endpoint of [resolved.config.chat, resolved.config.answer]) {
      expect(endpoint.headers).toEqual({ "User-Agent": "Answra/0.1.0" });
      expect(endpoint.sessionHeader).toBe("x-opencode-session");
    }
  });

  it("falls back to the chat model for answer when answerModel is empty", async () => {
    const store = createFakeStore(
      {
        source: "local",
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "local-model",
      },
      "local-key",
    );
    const resolved = await createRouter(store).resolve();
    expect(resolved.config.answer.model).toBe("local-model");
  });

  it("rejects local calls that are not configured with a configuration hint", async () => {
    const router = createRouter(createFakeStore({ source: "local", baseUrl: "", model: "" }));
    await expect(router.resolve()).rejects.toThrow("请先在设置 → 模型中配置本地模型服务");
  });

  it("resolves the cloud subscription with the access token", async () => {
    const router = createRouter(createFakeStore({ source: "cloud", baseUrl: "", model: "" }));
    await expect(router.resolve()).resolves.toEqual({
      config: {
        chat: shared.cloudConfig?.chat,
        answer: {
          ...shared.cloudConfig?.answer,
          providerOptions: { reasoningEffort: "low" },
        },
      },
      accessToken: "cloud-token",
    });
  });

  it("applies local answer provider options to the cloud answer endpoint only", async () => {
    shared.cloudConfig = {
      chat: { baseUrl: "https://cloud.example/v1", model: "cloud-model", auth: "cloud" },
      answer: {
        baseUrl: "https://cloud.example/v1",
        model: "cloud-answer",
        auth: "cloud",
        providerOptions: { max_completion_tokens: 8000 },
      },
    };
    const store = createFakeStore({
      source: "cloud",
      baseUrl: "",
      model: "",
      answerProviderOptions: {
        max_completion_tokens: 4096,
        thinking: { type: "enabled" },
      },
    });

    const resolved = await createRouter(store).resolve();

    expect(resolved.config.answer.providerOptions).toEqual({
      max_completion_tokens: 4096,
      thinking: { type: "enabled" },
      // 答题固定 low，手工参数合并之后仍然保留。
      reasoningEffort: "low",
    });
    expect(resolved.config.chat).not.toHaveProperty("providerOptions");
  });

  it("applies local answer provider options to the local answer endpoint", async () => {
    const store = createFakeStore(
      {
        source: "local",
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "local-model",
        answerProviderOptions: { thinking: { type: "enabled" } },
      },
      "local-key",
    );

    const resolved = await createRouter(store).resolve();

    expect(resolved.config.answer.providerOptions).toEqual({
      thinking: { type: "enabled" },
      reasoningEffort: "low",
    });
    expect(resolved.config.chat).not.toHaveProperty("providerOptions");
  });

  it("maps the chat level to the chat endpoint and fixes answer at low", async () => {
    const store = createFakeStore({
      source: "local",
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      reasoning: "off",
    });
    const resolved = await createRouter(store).resolve();

    expect(resolved.config.chat.providerOptions).toEqual({
      thinking: { type: "disabled" },
    });
    // 答题不读取设置，固定 low。
    expect(resolved.config.answer.providerOptions).toEqual({ reasoningEffort: "low" });
  });

  it("sends low to answer even when chat has no reasoning setting", async () => {
    const store = createFakeStore({
      source: "local",
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
    });
    const resolved = await createRouter(store).resolve();

    expect(resolved.config.chat).not.toHaveProperty("providerOptions");
    expect(resolved.config.answer.providerOptions).toEqual({ reasoningEffort: "low" });
  });

  it("lets manual answer provider options override the fixed low without changing chat", async () => {
    const store = createFakeStore({
      source: "local",
      providerId: "qwen",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "qwen-plus",
      reasoning: "off",
      answerProviderOptions: { enable_thinking: false },
    });
    const resolved = await createRouter(store).resolve();

    expect(resolved.config.answer.providerOptions).toEqual({
      enable_thinking: false,
      thinking_budget: 4096,
    });
    expect(resolved.config.chat.providerOptions).toEqual({ enable_thinking: false });
  });

  it("uses the OpenAI-compatible mapping for cloud: chat from settings, answer low", async () => {
    const store = createFakeStore({
      source: "cloud",
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      reasoning: "off",
    });
    const resolved = await createRouter(store).resolve();

    expect(resolved.config.chat.providerOptions).toEqual({ reasoningEffort: "none" });
    expect(resolved.config.answer.providerOptions).toEqual({ reasoningEffort: "low" });
  });

  it("sends nothing to chat when the stored level is unsupported, but keeps answer at low", async () => {
    const store = createFakeStore({
      source: "local",
      providerId: "zhipu",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      model: "glm-5",
      // 旧配置里可能是 openai 的 off，切到智谱后不得把不支持的档位发出去。
      reasoning: "off",
    });
    const resolved = await createRouter(store).resolve();

    expect(resolved.config.chat).not.toHaveProperty("providerOptions");
    expect(resolved.config.answer.providerOptions).toEqual({ reasoningEffort: "low" });
  });

  it("rejects cloud calls without a session using the shared auth-required code", async () => {
    shared.hasSession = false;
    const router = createRouter(createFakeStore({ source: "cloud", baseUrl: "", model: "" }));
    await expect(router.resolve()).rejects.toThrow(AUTH_REQUIRED_CODE);
    await expect(router.canSend()).resolves.toBe(false);
  });

  it("ignores the local source when local is unavailable and uses the cloud", async () => {
    const store = createFakeStore(
      {
        source: "local",
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "local-model",
      },
      "local-key",
    );
    const router = createRouter(store, false);
    expect((await router.getView()).source).toBe("cloud");
    await expect(router.resolve()).resolves.toMatchObject({ accessToken: "cloud-token" });
  });

  it("rejects saving the local source when local is unavailable", async () => {
    const router = createRouter(createFakeStore(), false);
    await expect(
      router.save({ source: "local", baseUrl: "http://127.0.0.1:1234/v1", model: "m" }),
    ).rejects.toThrow("当前版本仅支持云端订阅");
  });

  it("saves the local settings and clears them back to cloud", async () => {
    const store = createFakeStore();
    const router = createRouter(store);
    const input = {
      source: "local" as const,
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "local-model",
      answerModel: "answer-model",
      apiKey: "local-key",
    };
    await expect(router.save(input)).resolves.toMatchObject({
      source: "local",
      configured: true,
    });
    expect(store.save).toHaveBeenCalledWith(input);
    await expect(router.clear()).resolves.toMatchObject({ source: "cloud", configured: false });
  });

  it("activates a saved target by identity and returns the latest view", async () => {
    const store = createFakeStore();
    const router = createRouter(store);

    await expect(
      router.activateSaved({ providerId: "deepseek", baseUrl: " https://api.deepseek.com/v1/ " }),
    ).resolves.toMatchObject({ source: "cloud" });
    // 端点归一由 findSavedLocalModel 负责；路由只去空白后原样提交身份。
    expect(store.activateSaved).toHaveBeenCalledWith({
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1/",
    });
  });

  it("rejects activating a saved target when local is unavailable", async () => {
    const router = createRouter(createFakeStore(), false);

    await expect(
      router.activateSaved({ providerId: "deepseek", baseUrl: "https://api.deepseek.com/v1" }),
    ).rejects.toThrow("当前版本仅支持云端订阅");
  });

  it("re-reads the shared config for every view and model resolution", async () => {
    const settings = {
      source: "local" as const,
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "first-model",
    };
    const store = createFakeStore(settings, "local-key");
    const router = createRouter(store);

    expect((await router.getView()).model).toBe("first-model");
    // 模拟 CLI 在桌面打开后改了同一份 config.json。
    settings.model = "second-model";

    expect((await router.getView()).model).toBe("second-model");
    await expect(router.resolve()).resolves.toMatchObject({
      config: { chat: { model: "second-model" } },
    });
  });
});

describe("local model availability", () => {
  it("allows local models when the release manifest carries the feature", () => {
    expect(isLocalModelAvailable(true, ["answer", "local-model"])).toBe(true);
  });

  it("keeps packaged builds without the feature on cloud", () => {
    expect(isLocalModelAvailable(true, ["answer", "interview"])).toBe(false);
  });

  it("allows local models in development regardless of the manifest", () => {
    expect(isLocalModelAvailable(false, ["answer"])).toBe(true);
  });
});

describe("model settings validation", () => {
  it("normalizes a valid local settings payload", () => {
    expect(
      validateModelSettings({
        source: "local",
        baseUrl: " http://127.0.0.1:1234/v1/ ",
        model: " local-model ",
        answerModel: "  ",
        apiKey: "  ",
      }),
    ).toEqual({
      source: "local",
      baseUrl: "http://127.0.0.1:1234/v1/",
      model: "local-model",
      answerModel: undefined,
      apiKey: undefined,
    });
  });

  it("rejects a local endpoint without a model id", () => {
    expect(() =>
      validateModelSettings({ source: "local", baseUrl: "http://127.0.0.1:1234/v1", model: " " }),
    ).toThrow("请填写模型 ID");
  });

  it("rejects a non-http local endpoint", () => {
    expect(() =>
      validateModelSettings({ source: "local", baseUrl: "ftp://127.0.0.1", model: "m" }),
    ).toThrow("http(s)://");
  });

  it("rejects an endpoint with embedded credentials", () => {
    expect(() =>
      validateModelSettings({
        source: "local",
        baseUrl: "http://user:pass@127.0.0.1/v1",
        model: "m",
      }),
    ).toThrow("账号密码");
  });

  it("defaults an unknown source to cloud", () => {
    expect(validateModelSettings({ source: "other", baseUrl: "", model: "" }).source).toBe("cloud");
  });

  it("normalizes a saved target and requires the provider and endpoint", () => {
    expect(
      validateSavedTarget({
        providerId: " deepseek ",
        baseUrl: " https://api.deepseek.com/v1/ ",
      }),
    ).toEqual({
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1/",
    });
    // 目录外 id 与 Key 的 account 规则一致，收敛到 custom。
    expect(
      validateSavedTarget({ providerId: "unknown", baseUrl: "http://127.0.0.1:1234/v1" })
        .providerId,
    ).toBe("custom");
    expect(() => validateSavedTarget({ baseUrl: "https://api.deepseek.com/v1" })).toThrow(
      "缺少厂商",
    );
    expect(() => validateSavedTarget({ providerId: "deepseek", baseUrl: " " })).toThrow("缺少端点");
  });

  it("normalizes the unified reasoning level", () => {
    expect(
      validateModelSettings({ source: "cloud", baseUrl: "", model: "", reasoning: " high " })
        .reasoning,
    ).toBe("high");
    expect(
      validateModelSettings({ source: "cloud", baseUrl: "", model: "", reasoning: "turbo" }),
    ).not.toHaveProperty("reasoning");
  });

  it("keeps a catalog provider id and folds an unknown one into custom", () => {
    expect(
      validateModelSettings({
        source: "local",
        providerId: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        model: "deepseek-chat",
      }).providerId,
    ).toBe("deepseek");
    expect(
      validateModelSettings({
        source: "local",
        providerId: "not-in-catalog",
        baseUrl: "https://example.com/v1",
        model: "m",
      }).providerId,
    ).toBe("custom");
    // 完全没给 id 时保持缺省，交给下层按端点反查。
    expect(
      validateModelSettings({
        source: "local",
        baseUrl: "https://api.deepseek.com/v1",
        model: "m",
      }).providerId,
    ).toBeUndefined();
  });
});

describe("model settings view", () => {
  it("folds the local source into cloud when local is unavailable", () => {
    const view = toView(
      { source: "local", baseUrl: "http://127.0.0.1:1234/v1", model: "m" },
      false,
    );
    expect(view.source).toBe("cloud");
    expect(view.localAvailable).toBe(false);
  });

  it("keeps the local source in development", () => {
    const view = toView({ source: "local", baseUrl: "http://127.0.0.1:1234/v1", model: "m" }, true);
    expect(view.source).toBe("local");
    expect(view.configured).toBe(true);
  });

  it("exposes the catalog provider id and falls back to custom", () => {
    expect(
      toView(
        {
          source: "local",
          providerId: "qwen",
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          model: "qwen-max",
        },
        true,
      ).providerId,
    ).toBe("qwen");
    expect(
      toView({ source: "local", baseUrl: "http://127.0.0.1:1234/v1", model: "m" }, true).providerId,
    ).toBe("custom");
  });
});
