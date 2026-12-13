import type { ModelCredentialStore } from "@answra/credentials";
import type { ConversationModelConfig, SavedModelSummary, SavedModelTarget } from "@answra/shared";
import { describe, expect, it, vi } from "vitest";
import type {
  ModelSettings,
  ModelSettingsSnapshot,
  ProviderKeyStore,
  SavedModelList,
} from "../../src/model/ports";
import { TuiViewStore } from "../../src/tui/app/viewStore";
import { createTuiPanelHandlers } from "../../src/tui/panelHandlers";
import type { TuiRunController } from "../../src/tui/runController";

const MODEL: ConversationModelConfig = {
  chat: {
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    auth: "local",
  },
  answer: {
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    auth: "local",
  },
};

const CURRENT: SavedModelSummary = {
  providerId: "custom",
  baseUrl: "http://127.0.0.1:1234/v1",
  model: "local-model",
};
const SAVED: SavedModelSummary = {
  providerId: "deepseek",
  baseUrl: "https://api.deepseek.com/v1",
  model: "deepseek-chat",
};

type SessionFake = {
  readonly setModel: ReturnType<typeof vi.fn>;
  readonly setAccessToken: ReturnType<typeof vi.fn>;
};

interface HandlerOptions {
  readonly remote?: boolean;
  /** `null` 表示当前没有会话；缺省创建一个假会话。 */
  readonly session?: SessionFake | null;
  readonly runActive?: boolean;
  readonly savedModels?: () => Promise<SavedModelList>;
  readonly activateSaved?: (target: SavedModelTarget) => Promise<ConversationModelConfig>;
  readonly snapshot?: () => Promise<ModelSettingsSnapshot>;
  readonly readKey?: () => Promise<string | null>;
  readonly keys?: ProviderKeyStore;
  readonly cancelSession?: (conversationId: string) => boolean;
}

function createHandlers({
  remote = false,
  session,
  runActive = false,
  savedModels = async () => ({ current: CURRENT, saved: [SAVED] }),
  activateSaved = async () => MODEL,
  snapshot = async () => ({
    source: "local" as const,
    local: { baseUrl: "", chatModel: "" },
    configured: false,
  }),
  readKey = async () => "sk-new",
  keys,
  cancelSession = vi.fn(() => true),
}: HandlerOptions = {}) {
  const store = new TuiViewStore();
  const activeSession =
    session === null ? undefined : (session ?? { setModel: vi.fn(), setAccessToken: vi.fn() });
  const controller = {
    activeSession,
    runtime: () => ({ runActive, compactionActive: false }),
    cancelSession,
  } as unknown as TuiRunController;
  const modelSettings: ModelSettings = {
    resolve: vi.fn(async () => MODEL),
    snapshot: vi.fn(snapshot),
    addLocal: vi.fn(async () => MODEL),
    switchChatModel: vi.fn(async () => MODEL),
    setReasoning: vi.fn(async () => MODEL),
    clearLocal: vi.fn(async () => {}),
    savedModels: vi.fn(savedModels),
    activateSaved: vi.fn(activateSaved),
  };
  const modelCredentials: ModelCredentialStore = {
    read: vi.fn(readKey),
    write: vi.fn(async () => {}),
    clear: vi.fn(async () => {}),
  };
  const ensureSession = vi.fn(async () => {});

  const handlers = createTuiPanelHandlers({
    store,
    controller: () => controller,
    isRemoteTarget: () => remote,
    modelSettings,
    modelCredentials,
    providerKeys: () => keys,
    modelCatalog: { list: vi.fn(async () => []) },
    ensureSession,
  });

  return {
    handlers,
    store,
    activeSession,
    modelSettings,
    modelCredentials,
    ensureSession,
    cancelSession,
  };
}

describe("panel handlers /provider", () => {
  it("writes the target config before reading the new provider key", async () => {
    const calls: string[] = [];
    const { handlers, activeSession, store } = createHandlers({
      activateSaved: async () => {
        calls.push("activate");
        return MODEL;
      },
      readKey: async () => {
        calls.push("read");
        return "sk-new";
      },
    });

    await handlers.activateProvider({
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
    });

    expect(calls).toEqual(["activate", "read"]);
    expect(activeSession?.setModel).toHaveBeenCalledWith(MODEL);
    expect(activeSession?.setAccessToken).toHaveBeenCalledWith("sk-new");
    expect(store.getSnapshot().panel).toBeUndefined();
    expect(store.getSnapshot().modelLabel).toBe("deepseek-chat");
    expect(store.getSnapshot().notifications.current?.text).toContain("DeepSeek");
  });

  it("warns instead of opening a panel when the new provider has no key", async () => {
    const { handlers, store } = createHandlers({
      readKey: async () => null,
    });

    await handlers.activateProvider({
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
    });

    expect(store.getSnapshot().panel).toBeUndefined();
    expect(store.getSnapshot().notifications.current?.text).toContain("/provider");
  });

  it("does not read local credentials for a remote target", async () => {
    const { handlers, modelCredentials, ensureSession } = createHandlers({
      remote: true,
      session: null,
    });

    await handlers.activateProvider({
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
    });

    expect(modelCredentials.read).not.toHaveBeenCalled();
    expect(ensureSession).toHaveBeenCalledWith(MODEL, undefined);
  });

  it("rejects activation while a run is active without touching settings", async () => {
    const { handlers, modelSettings } = createHandlers({ runActive: true });

    await expect(
      handlers.activateProvider({
        providerId: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
      }),
    ).rejects.toThrow("切换模型厂商");
    expect(modelSettings.activateSaved).not.toHaveBeenCalled();
  });

  it("loads the saved provider list and reports read failures", async () => {
    const { handlers } = createHandlers();
    expect(await handlers.loadProviders()).toEqual({
      current: CURRENT,
      saved: [SAVED],
      canEditKeys: false,
    });

    const failing = createHandlers({
      savedModels: async () => {
        throw new Error("host 版本过旧");
      },
    });
    expect(await failing.handlers.loadProviders()).toEqual({
      saved: [],
      canEditKeys: false,
      error: "host 版本过旧",
    });
  });

  it("marks the providers that already have a key on the local target", async () => {
    const has = vi.fn(async (providerId: string) => providerId === "deepseek");
    const { handlers } = createHandlers({ keys: { has, set: vi.fn(async () => {}) } });

    const data = await handlers.loadProviders();

    expect(data.canEditKeys).toBe(true);
    expect(data.keyed).toEqual(["deepseek"]);
    expect(has).toHaveBeenCalledWith("custom");
    expect(has).toHaveBeenCalledWith("qwen");
  });

  it("keeps the list usable when key status cannot be read", async () => {
    const { handlers } = createHandlers({
      keys: {
        has: async () => {
          throw new Error("系统凭据库不可用");
        },
        set: vi.fn(async () => {}),
      },
    });

    const data = await handlers.loadProviders();

    expect(data.canEditKeys).toBe(true);
    expect(data.keyed).toBeUndefined();
    expect(data.keyStatusError).toBe("系统凭据库不可用");
  });

  it("prefills a catalog provider with its preset endpoint and no key", async () => {
    const has = vi.fn(async () => false);
    const { handlers } = createHandlers({ keys: { has, set: vi.fn(async () => {}) } });

    const form = await handlers.loadProviderForm({ kind: "new", providerId: "deepseek" });

    expect(form).toMatchObject({
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      chatModel: "",
      apiKey: "",
      hasKey: false,
      canEditKey: true,
    });
  });

  it("leaves the endpoint empty for a new custom provider", async () => {
    const { handlers } = createHandlers({
      keys: { has: async () => false, set: vi.fn(async () => {}) },
    });

    const form = await handlers.loadProviderForm({ kind: "new", providerId: "custom" });

    expect(form).toMatchObject({ providerId: "custom", baseUrl: "", chatModel: "" });
  });

  it("switches to the saved provider before prefilling its form", async () => {
    const calls: string[] = [];
    const { handlers, activeSession } = createHandlers({
      activateSaved: async () => {
        calls.push("activate");
        return MODEL;
      },
      snapshot: async () => ({
        source: "local",
        local: { baseUrl: MODEL.chat.baseUrl, chatModel: MODEL.chat.model },
        configured: true,
      }),
      keys: { has: async () => true, set: vi.fn(async () => {}) },
    });

    const form = await handlers.loadProviderForm({
      kind: "saved",
      target: { providerId: "deepseek", baseUrl: "https://api.deepseek.com/v1" },
    });

    expect(calls).toEqual(["activate"]);
    expect(activeSession?.setModel).toHaveBeenCalledWith(MODEL);
    expect(form).toMatchObject({
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      chatModel: "deepseek-chat",
      apiKey: "sk-new",
    });
  });

  it("saves a catalog provider with the preset endpoint and writes the key", async () => {
    const set = vi.fn(async () => {});
    const { handlers, modelSettings, activeSession, store } = createHandlers({
      keys: { has: async () => false, set },
    });

    await handlers.saveProvider({
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      chatModel: "deepseek-chat",
      apiKey: { kind: "set", value: "sk-new" },
    });

    expect(modelSettings.addLocal).toHaveBeenCalledWith({
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      chatModel: "deepseek-chat",
    });
    expect(set).toHaveBeenCalledWith("deepseek", "sk-new");
    expect(activeSession?.setAccessToken).toHaveBeenCalledWith("sk-new");
    expect(store.getSnapshot().panel).toBeUndefined();
  });

  it("rejects a catalog provider whose endpoint was tampered with", async () => {
    const { handlers, modelSettings } = createHandlers({
      keys: { has: async () => false, set: vi.fn(async () => {}) },
    });

    await expect(
      handlers.saveProvider({
        providerId: "deepseek",
        baseUrl: "https://evil.example/v1",
        chatModel: "deepseek-chat",
        apiKey: { kind: "keep" },
      }),
    ).rejects.toThrow("端点由厂商决定");
    expect(modelSettings.addLocal).not.toHaveBeenCalled();
  });

  it("saves a custom provider that points at a catalog endpoint under custom", async () => {
    const set = vi.fn(async () => {});
    const { handlers, modelSettings } = createHandlers({
      keys: { has: async () => false, set },
    });

    await handlers.saveProvider({
      providerId: "custom",
      baseUrl: "https://api.deepseek.com/v1",
      chatModel: "deepseek-chat",
      apiKey: { kind: "set", value: "sk-own" },
    });

    // 同一份官方端点可以用自己的 Key；身份必须落成 custom，不能被反查成 deepseek。
    expect(modelSettings.addLocal).toHaveBeenCalledWith({
      providerId: "custom",
      baseUrl: "https://api.deepseek.com/v1",
      chatModel: "deepseek-chat",
    });
    expect(set).toHaveBeenCalledWith("custom", "sk-own");
  });

  it("clears the provider key when the form asks to clear", async () => {
    const set = vi.fn(async () => {});
    const { handlers, activeSession } = createHandlers({
      keys: { has: async () => true, set },
    });

    await handlers.saveProvider({
      providerId: "custom",
      baseUrl: "http://127.0.0.1:1234/v1",
      chatModel: "local-model",
      apiKey: { kind: "clear" },
    });

    expect(set).toHaveBeenCalledWith("custom", "");
    expect(activeSession?.setAccessToken).toHaveBeenCalledWith("");
  });

  it("rejects saving while a run is active without writing settings", async () => {
    const set = vi.fn(async () => {});
    const { handlers, modelSettings } = createHandlers({
      runActive: true,
      keys: { has: async () => false, set },
    });

    await expect(
      handlers.saveProvider({
        providerId: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        chatModel: "deepseek-chat",
        apiKey: { kind: "set", value: "sk-new" },
      }),
    ).rejects.toThrow("修改模型配置");
    expect(modelSettings.addLocal).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });
});

describe("panel handlers / reasoning", () => {
  it("reads the status label from the newly selected model", async () => {
    const { handlers, store } = createHandlers({
      snapshot: async () => ({
        source: "local",
        local: {
          providerId: "deepseek",
          baseUrl: "https://api.deepseek.com/v1",
          chatModel: "deepseek-chat",
        },
        configured: true,
        reasoning: "high",
      }),
    });

    await handlers.selectModel("deepseek-reasoner");

    expect(store.getSnapshot().reasoningLabel).toBe("高");
  });

  it("clears the label and stays silent when the target model has no level", async () => {
    const { handlers, store } = createHandlers();

    await handlers.selectModel("next-model");

    expect(store.getSnapshot().reasoningLabel).toBeUndefined();
    expect(notificationTexts(store)).not.toContainEqual(expect.stringContaining("不支持"));
  });

  it("warns only when the stored level is unsupported by the current provider", async () => {
    const { handlers, store } = createHandlers({
      snapshot: async () => ({
        source: "local",
        local: {
          providerId: "zhipu",
          baseUrl: "https://open.bigmodel.cn/api/paas/v4",
          chatModel: "glm-5",
        },
        configured: true,
        // 旧配置可能存着智谱没有的档位：这才是兼容性提示。
        reasoning: "medium",
      }),
    });

    await handlers.selectModel("glm-5");

    expect(store.getSnapshot().reasoningLabel).toBeUndefined();
    expect(notificationTexts(store)).toContainEqual(expect.stringContaining("不被当前厂商支持"));
  });

  it("applies the picked level to the active session and status line", async () => {
    const { handlers, store, activeSession } = createHandlers({
      snapshot: async () => ({
        source: "local",
        local: {
          providerId: "deepseek",
          baseUrl: "https://api.deepseek.com/v1",
          chatModel: "deepseek-chat",
        },
        configured: true,
        reasoning: "max",
      }),
    });

    await handlers.selectEffort("max");

    expect(activeSession?.setModel).toHaveBeenCalledWith(MODEL);
    expect(store.getSnapshot().reasoningLabel).toBe("最高");
  });
});

describe("panel handlers /sessions", () => {
  it("forwards stop to the run controller", async () => {
    const { handlers, cancelSession } = createHandlers();

    await handlers.stopSession("conversation-2");

    expect(cancelSession).toHaveBeenCalledWith("conversation-2");
  });

  it("rejects stopping a session that has no turn", async () => {
    const cancelSession = vi.fn(() => false);
    const { handlers } = createHandlers({ cancelSession });

    await expect(handlers.stopSession("conversation-2")).rejects.toThrow("没有可停止的回合");
  });
});

/** 当前与排队中的通知文本；用于断言没有误报。 */
function notificationTexts(store: TuiViewStore): string[] {
  const state = store.getSnapshot().notifications;
  return [state.current, ...state.queue].flatMap((item) => (item === null ? [] : [item.text]));
}
