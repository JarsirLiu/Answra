import type { ClientConfig } from "@answra/config";
import { AI_SERVICE_BASE_URL, CLI_MODEL } from "@answra/shared";
import { describe, expect, it } from "vitest";
import type { ModelSettingsStore } from "../../src/model/ports";
import { ModelSettingsService } from "../../src/model/settingsService";

function sharedConfig(overrides: Partial<ClientConfig["model"]["local"]> = {}): ClientConfig {
  return {
    version: 1,
    model: {
      source: "cloud",
      local: {
        baseUrl: "http://127.0.0.1:1234/v1",
        chatModel: "shared-model",
        answerModel: "shared-answer",
        ...overrides,
      },
    },
  };
}

function createSettings(initial: ClientConfig | null = null) {
  let config = initial;
  const store: ModelSettingsStore = {
    read: async () => config,
    write: async (next) => {
      config = next;
    },
    update: async (update) => {
      const next = update(config);
      config = next;
      return next;
    },
  };
  return { settings: new ModelSettingsService(store), read: () => config };
}

function envOverrides(values: Record<string, string | undefined>) {
  return {
    baseUrl: values[AI_SERVICE_BASE_URL],
    chatModel: values[CLI_MODEL],
  };
}

describe("ModelSettingsService.resolve", () => {
  it("maps the same local endpoint to chat and answer", async () => {
    const { settings } = createSettings();
    const model = await settings.resolve([
      { baseUrl: "http://127.0.0.1:1234/v1/", chatModel: " local-model " },
    ]);

    expect(model).toEqual({
      chat: { baseUrl: "http://127.0.0.1:1234/v1", model: "local-model", auth: "local" },
      answer: { baseUrl: "http://127.0.0.1:1234/v1", model: "local-model", auth: "local" },
    });
  });

  it("lets earlier overrides win per field and falls through empty values", async () => {
    const { settings } = createSettings();
    const model = await settings.resolve([
      { baseUrl: "https://example.com/v1" },
      envOverrides({
        [AI_SERVICE_BASE_URL]: "http://ignored:1234/v1",
        [CLI_MODEL]: "env-model",
      }),
    ]);

    expect(model.chat).toEqual({
      baseUrl: "https://example.com/v1",
      model: "env-model",
      auth: "local",
    });
  });

  it("fails explicitly when required values are absent", async () => {
    const { settings } = createSettings();

    await expect(settings.resolve([])).rejects.toThrow(
      `缺少 ${AI_SERVICE_BASE_URL}（共享配置也没有本地模型地址）。`,
    );
    await expect(settings.resolve([{ baseUrl: "http://127.0.0.1:1234/v1" }])).rejects.toThrow(
      `缺少 ${CLI_MODEL}（共享配置也没有本地模型 ID）。`,
    );
  });

  it("uses the shared local model when overrides are absent", async () => {
    const { settings } = createSettings(sharedConfig());

    await expect(settings.resolve([])).resolves.toEqual({
      chat: { baseUrl: "http://127.0.0.1:1234/v1", model: "shared-model", auth: "local" },
      answer: {
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "shared-answer",
        auth: "local",
      },
    });
  });

  it("overrides shared values per field and reuses the model override for answer", async () => {
    const { settings } = createSettings(sharedConfig());
    const model = await settings.resolve([{ chatModel: "option-model" }]);

    expect(model).toEqual({
      chat: { baseUrl: "http://127.0.0.1:1234/v1", model: "option-model", auth: "local" },
      answer: { baseUrl: "http://127.0.0.1:1234/v1", model: "option-model", auth: "local" },
    });
  });

  it("does not invent a local endpoint when nothing is configured", async () => {
    const { settings } = createSettings(
      sharedConfig({ baseUrl: "", chatModel: "", answerModel: undefined }),
    );

    await expect(settings.resolve([])).rejects.toThrow("缺少 ANSWRA_AI_BASE_URL");
  });

  it("rejects malformed, non-http, and credentialed endpoints", async () => {
    const { settings } = createSettings();
    for (const baseUrl of [
      "not-a-url",
      "ftp://example.com/v1",
      "http://user:pass@example.com/v1",
    ]) {
      await expect(settings.resolve([{ baseUrl, chatModel: "m" }])).rejects.toThrow("本地模型地址");
    }
  });
});

describe("ModelSettingsService persistence", () => {
  it("adds a local model, marks the source local, and reports a snapshot", async () => {
    const { settings, read } = createSettings();

    const model = await settings.addLocal({
      baseUrl: "http://127.0.0.1:1234/v1/",
      chatModel: " qwen ",
      answerModel: " qwen-vl ",
    });

    expect(model.chat.model).toBe("qwen");
    expect(read()).toEqual({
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
    await expect(settings.snapshot()).resolves.toEqual({
      source: "local",
      local: {
        baseUrl: "http://127.0.0.1:1234/v1",
        chatModel: "qwen",
        answerModel: "qwen-vl",
      },
      configured: true,
    });
  });

  it("switches the chat model while preserving the endpoint and answer model", async () => {
    const { settings, read } = createSettings(sharedConfig());

    await settings.switchChatModel(" next ");

    expect(read()).toEqual({
      version: 1,
      model: {
        source: "local",
        local: {
          baseUrl: "http://127.0.0.1:1234/v1",
          chatModel: "next",
          answerModel: "shared-answer",
        },
      },
    });
  });

  it("rejects switching without a configured local endpoint", async () => {
    const { settings } = createSettings();

    await expect(settings.switchChatModel("next")).rejects.toThrow("尚未配置本地模型");
  });

  it("clears the local model and returns the source to cloud", async () => {
    const { settings, read } = createSettings(sharedConfig());

    await settings.clearLocal();

    expect(read()).toEqual({
      version: 1,
      model: { source: "cloud", local: { baseUrl: "", chatModel: "" } },
    });
  });

  it("keeps the previous endpoint in saved when CLI switches providers", async () => {
    // 桌面需要看到 CLI 换走的旧配置，切换厂商时列表里仍能切回来。
    const { settings, read } = createSettings();

    await settings.addLocal({
      baseUrl: "https://api.deepseek.com/v1",
      chatModel: "deepseek-chat",
    });
    await settings.addLocal({
      baseUrl: "https://api.moonshot.cn/v1",
      chatModel: "kimi-k2",
    });

    expect(read()?.model).toMatchObject({
      local: { providerId: "moonshot", chatModel: "kimi-k2" },
      saved: [
        {
          providerId: "deepseek",
          baseUrl: "https://api.deepseek.com/v1",
          chatModel: "deepseek-chat",
        },
      ],
    });
  });

  it("clears saved entries along with the local model", async () => {
    const { settings, read } = createSettings();

    await settings.addLocal({
      baseUrl: "https://api.deepseek.com/v1",
      chatModel: "deepseek-chat",
    });
    await settings.addLocal({
      baseUrl: "https://api.moonshot.cn/v1",
      chatModel: "kimi-k2",
    });
    await settings.clearLocal();

    expect(read()?.model).not.toHaveProperty("saved");
    expect(read()?.model.local).toEqual({ baseUrl: "", chatModel: "" });
  });

  it("only replaces the model section and keeps tts, asr and answer", async () => {
    // 桌面与 CLI 共用一个 config.json；整份覆盖会把桌面配好的语音设置抹掉。
    const { settings, read } = createSettings({
      ...sharedConfig(),
      answer: { providerOptions: { thinking: { type: "enabled" } } },
      tts: { provider: null },
      asr: { provider: null },
    });

    await settings.addLocal({
      baseUrl: "https://api.deepseek.com/v1",
      chatModel: "deepseek-chat",
    });

    expect(read()).toMatchObject({
      model: { source: "local", local: { baseUrl: "https://api.deepseek.com/v1" } },
      answer: { providerOptions: { thinking: { type: "enabled" } } },
      tts: { provider: null },
      asr: { provider: null },
    });
  });
});

describe("ModelSettingsService reasoning", () => {
  const deepseek = {
    providerId: "deepseek",
    baseUrl: "https://api.deepseek.com/v1",
    chatModel: "deepseek-chat",
  };

  function configWithReasoning(reasoning?: ClientConfig["model"]["reasoning"]): ClientConfig {
    return {
      version: 1,
      model: {
        source: "local",
        local: deepseek,
        ...(reasoning === undefined ? {} : { reasoning }),
      },
    };
  }

  it("sends the shared level on both chat and answer endpoints", async () => {
    const { settings } = createSettings(configWithReasoning("high"));

    const model = await settings.resolve([]);

    expect(model.chat.providerOptions).toEqual({ reasoningEffort: "high" });
    expect(model.answer.providerOptions).toEqual({ reasoningEffort: "high" });
  });

  it("sends nothing when the level is unset or unsupported by the provider", async () => {
    const unset = createSettings(configWithReasoning()).settings;
    const unsupported = createSettings(configWithReasoning("medium")).settings;

    await expect(unset.resolve([])).resolves.toEqual({
      chat: { baseUrl: deepseek.baseUrl, model: "deepseek-chat", auth: "local" },
      answer: { baseUrl: deepseek.baseUrl, model: "deepseek-chat", auth: "local" },
    });
    // deepseek 没有 medium：不发参数，也不做就近映射。
    expect((await unsupported.resolve([])).chat).not.toHaveProperty("providerOptions");
  });

  it("persists a supported level and applies it immediately", async () => {
    const { settings, read } = createSettings(configWithReasoning());

    const model = await settings.setReasoning("max");

    expect(read()?.model.reasoning).toBe("max");
    expect(model.chat.providerOptions).toEqual({ reasoningEffort: "max" });
    await expect(settings.snapshot()).resolves.toMatchObject({ reasoning: "max" });
  });

  it("rejects a level the current provider does not support without writing", async () => {
    const { settings, read } = createSettings(configWithReasoning());

    await expect(settings.setReasoning("minimal")).rejects.toThrow(
      "当前厂商不支持推理强度 minimal",
    );
    expect(read()?.model).not.toHaveProperty("reasoning");
  });

  it("clears the stored level so the provider default applies", async () => {
    const { settings, read } = createSettings(configWithReasoning("high"));

    const model = await settings.setReasoning(undefined);

    expect(read()?.model).not.toHaveProperty("reasoning");
    expect(model.chat).not.toHaveProperty("providerOptions");
    await expect(settings.snapshot()).resolves.not.toHaveProperty("reasoning");
  });

  it("keeps the level when only the model changes inside the same provider", async () => {
    const { settings, read } = createSettings(configWithReasoning("high"));

    await settings.switchChatModel("deepseek-reasoner");

    expect(read()?.model).toMatchObject({
      reasoning: "high",
      local: { chatModel: "deepseek-reasoner" },
    });
  });

  it("drops the level when the newly activated provider does not support it", async () => {
    const { settings, read } = createSettings(configWithReasoning("medium"));

    await settings.addLocal({
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      chatModel: "glm-5",
    });

    expect(read()?.model).not.toHaveProperty("reasoning");
  });
});

describe("ModelSettingsService saved models", () => {
  const deepseekLocal = {
    providerId: "deepseek",
    baseUrl: "https://api.deepseek.com/v1",
    chatModel: "deepseek-chat",
  };
  const qwenLocal = {
    providerId: "qwen",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    chatModel: "qwen-max",
  };

  function configWithSaved(): ClientConfig {
    return {
      version: 1,
      model: { source: "local", local: deepseekLocal, saved: [qwenLocal] },
    };
  }

  it("lists the current entry and other saved providers without secrets", async () => {
    const { settings } = createSettings(configWithSaved());

    expect(await settings.savedModels()).toEqual({
      current: {
        providerId: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        model: "deepseek-chat",
      },
      saved: [
        {
          providerId: "qwen",
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          model: "qwen-max",
        },
      ],
    });
  });

  it("omits current when the local config is empty", async () => {
    const { settings } = createSettings();

    expect(await settings.savedModels()).toEqual({ saved: [] });
  });

  it("switches to a saved entry and keeps the previous one", async () => {
    const { settings, read } = createSettings(configWithSaved());

    const model = await settings.activateSaved({
      providerId: "qwen",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    });

    expect(model.chat).toEqual({
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "qwen-max",
      auth: "local",
    });
    expect(read()?.model.local).toEqual(qwenLocal);
    expect(read()?.model.saved).toEqual([deepseekLocal]);
  });

  it("rejects an unknown target without writing", async () => {
    const { settings, read } = createSettings(configWithSaved());
    const before = read();

    await expect(
      settings.activateSaved({
        providerId: "openai",
        baseUrl: "https://api.openai.com/v1",
      }),
    ).rejects.toThrow("未找到该模型配置");

    expect(read()).toBe(before);
  });
});
