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
  const openPanel = vi.fn();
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
    openPanel,
  };
  return { deps, store, setReasoning, setModel, openPanel };
}

describe("handleEffort", () => {
  it("opens the effort panel without arguments", async () => {
    const { deps, setReasoning, openPanel } = createDeps(snapshot({ reasoning: "high" }));

    await handleEffort([], deps);

    expect(openPanel).toHaveBeenCalledWith("effort");
    expect(setReasoning).not.toHaveBeenCalled();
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
