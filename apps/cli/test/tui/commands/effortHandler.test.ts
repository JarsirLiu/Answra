import type { ConversationModelConfig } from "@answra/shared";
import { describe, expect, it, vi } from "vitest";
import type { ModelSettings, ModelSettingsSnapshot } from "../../../src/model/ports";
import type { CodingSession } from "../../../src/session/codingSession";
import { TuiViewStore } from "../../../src/tui/app/viewStore";
import { handleEffort } from "../../../src/tui/commands/handlers/model";
import type { TuiModelDeps } from "../../../src/tui/commands/ports";

const MODEL: ConversationModelConfig = {
  chat: { baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", auth: "local" },
  answer: { baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", auth: "local" },
};

function snapshot(overrides: Partial<ModelSettingsSnapshot> = {}): ModelSettingsSnapshot {
  return {
    source: "local",
    local: {
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      chatModel: "deepseek-chat",
    },
    configured: true,
    ...overrides,
  };
}

function createDeps(current: ModelSettingsSnapshot = snapshot()) {
  const store = new TuiViewStore();
  const setReasoning = vi.fn(async () => MODEL);
  const setModel = vi.fn();
  const modelSettings: ModelSettings = {
    resolve: vi.fn(async () => MODEL),
    snapshot: vi.fn(async () => current),
    addLocal: vi.fn(async () => MODEL),
    switchChatModel: vi.fn(async () => MODEL),
    setReasoning,
    clearLocal: vi.fn(async () => {}),
    savedModels: vi.fn(async () => ({ saved: [] })),
    activateSaved: vi.fn(async () => MODEL),
  };
  const deps: TuiModelDeps = {
    store,
    modelSettings,
    getSession: () => ({ setModel }) as unknown as CodingSession,
    configureSession: vi.fn(async () => {}),
    openPanel: vi.fn(),
  };
  return { deps, store, setReasoning, setModel };
}

describe("handleEffort", () => {
  it("reports the current level and the provider's options without arguments", async () => {
    const { deps, store, setReasoning } = createDeps(snapshot({ reasoning: "high" }));

    await handleEffort([], deps);

    const notice = store.getSnapshot().notifications.current;
    expect(notice?.text).toContain("当前推理强度：高（high）");
    expect(notice?.text).toContain("可选：off / low / high / max");
    expect(setReasoning).not.toHaveBeenCalled();
  });

  it("warns when the stored level no longer exists on the current provider", async () => {
    const { deps, store } = createDeps(
      snapshot({
        reasoning: "medium",
        local: {
          providerId: "zhipu",
          baseUrl: "https://open.bigmodel.cn/api/paas/v4",
          chatModel: "glm-5",
        },
      }),
    );

    await handleEffort([], deps);

    const notice = store.getSnapshot().notifications.current;
    expect(notice?.text).toContain("旧档位 medium 不被当前厂商支持");
    expect(notice?.text).toContain("当前推理强度：默认（不发送参数，由厂商决定）");
    expect(notice?.text).toContain("可选：low / high / max");
  });

  it("persists the level and applies it to the active session", async () => {
    const { deps, store, setReasoning, setModel } = createDeps();

    await handleEffort(["max"], deps);

    expect(setReasoning).toHaveBeenCalledWith("max");
    expect(setModel).toHaveBeenCalledWith(MODEL);
    expect(store.getSnapshot().modelLabel).toBe("deepseek-chat");
    expect(store.getSnapshot().reasoningLabel).toBe("最高");
    expect(store.getSnapshot().notifications.current?.tone).toBe("success");
  });

  it("maps `default` back to the provider default and clears the label", async () => {
    const { deps, store, setReasoning } = createDeps(snapshot({ reasoning: "high" }));

    await handleEffort(["default"], deps);

    expect(setReasoning).toHaveBeenCalledWith(undefined);
    expect(store.getSnapshot().reasoningLabel).toBeUndefined();
    expect(store.getSnapshot().notifications.current?.text).toContain("恢复为厂商默认");
  });

  it("rejects unknown levels and extra arguments", async () => {
    const { deps, setReasoning } = createDeps();

    await expect(handleEffort(["turbo"], deps)).rejects.toThrow("未知推理强度：turbo");
    await expect(handleEffort(["high", "max"], deps)).rejects.toThrow("用法：/effort");
    expect(setReasoning).not.toHaveBeenCalled();
  });

  it("refuses to run before a local model is configured", async () => {
    const { deps } = createDeps(snapshot({ configured: false }));

    await expect(handleEffort([], deps)).rejects.toThrow("尚未配置本地模型");
  });
});
