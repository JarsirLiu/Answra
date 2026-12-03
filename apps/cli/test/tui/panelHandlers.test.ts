import type { ModelCredentialStore } from "@answra/credentials";
import type { ConversationModelConfig, SavedModelSummary, SavedModelTarget } from "@answra/shared";
import { describe, expect, it, vi } from "vitest";
import type { ModelSettings, SavedModelList } from "../../src/model/ports";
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
  readonly readKey?: () => Promise<string | null>;
}

function createHandlers({
  remote = false,
  session,
  runActive = false,
  savedModels = async () => ({ current: CURRENT, saved: [SAVED] }),
  activateSaved = async () => MODEL,
  readKey = async () => "sk-new",
}: HandlerOptions = {}) {
  const store = new TuiViewStore();
  const activeSession =
    session === null ? undefined : (session ?? { setModel: vi.fn(), setAccessToken: vi.fn() });
  const controller = {
    activeSession,
    runtime: () => ({ runActive, compactionActive: false }),
  } as unknown as TuiRunController;
  const modelSettings: ModelSettings = {
    resolve: vi.fn(async () => MODEL),
    snapshot: vi.fn(async () => ({
      source: "local" as const,
      local: { baseUrl: "", chatModel: "" },
      configured: false,
    })),
    addLocal: vi.fn(async () => MODEL),
    switchChatModel: vi.fn(async () => MODEL),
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

  it("opens /config focused on the API key when the new provider has none", async () => {
    const { handlers, store, activeSession } = createHandlers({
      readKey: async () => null,
    });

    await handlers.activateProvider({
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
    });

    expect(activeSession?.setAccessToken).toHaveBeenCalledWith("");
    expect(store.getSnapshot().panel).toBe("config");
    expect(store.getSnapshot().configDraft).toEqual({ focus: "apiKey" });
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
    expect(await handlers.loadProviders()).toEqual({ current: CURRENT, saved: [SAVED] });

    const failing = createHandlers({
      savedModels: async () => {
        throw new Error("host 版本过旧");
      },
    });
    expect(await failing.handlers.loadProviders()).toEqual({
      saved: [],
      error: "host 版本过旧",
    });
  });

  it("prefills the catalog endpoint and focuses the chat model for add", async () => {
    const { handlers, store } = createHandlers();

    await handlers.addProviderPreset("deepseek");
    expect(store.getSnapshot().panel).toBe("config");
    expect(store.getSnapshot().configDraft).toEqual({
      baseUrl: "https://api.deepseek.com/v1",
      chatModel: "",
      answerModel: "",
      focus: "chatModel",
    });

    await handlers.addProviderPreset("custom");
    expect(store.getSnapshot().configDraft).toEqual({
      baseUrl: "",
      chatModel: "",
      answerModel: "",
      focus: "baseUrl",
    });
  });
});
