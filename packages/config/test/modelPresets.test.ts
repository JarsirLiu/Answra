import { describe, expect, it } from "vitest";
import type { ClientModelConfig, LocalModelConfig } from "../src/contracts";
import {
  activateLocalModel,
  findSavedLocalModel,
  localModelIdentity,
  localModelReasoningKey,
  modelReasoning,
  reasoningKey,
  savedModelSummary,
  withModelReasoning,
} from "../src/modelPresets";
import { parseClientConfig } from "../src/store";

const deepseek: LocalModelConfig = {
  providerId: "deepseek",
  baseUrl: "https://api.deepseek.com/v1",
  chatModel: "deepseek-chat",
};

const qwen: LocalModelConfig = {
  providerId: "qwen",
  baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  chatModel: "qwen-max",
};

const moonshot: LocalModelConfig = {
  providerId: "moonshot",
  baseUrl: "https://api.moonshot.cn/v1",
  chatModel: "kimi-k2",
};

function modelOf(local: LocalModelConfig, saved?: readonly LocalModelConfig[]): ClientModelConfig {
  return { source: "local", local, ...(saved === undefined ? {} : { saved }) };
}

describe("reasoning map helpers", () => {
  it("keys by normalized provider and trimmed model id", () => {
    expect(localModelReasoningKey(deepseek, " deepseek-reasoner ")).toBe(
      "deepseek/deepseek-reasoner",
    );
    // 目录外端点收敛到 custom，与 Key 的 account 规则一致。
    expect(reasoningKey("not-a-provider", "m")).toBe("custom/m");
  });

  it("writes and deletes one model entry without touching others", () => {
    const map = { "deepseek/deepseek-chat": "low" as const };

    expect(withModelReasoning(map, "deepseek/deepseek-reasoner", "high")).toEqual({
      "deepseek/deepseek-chat": "low",
      "deepseek/deepseek-reasoner": "high",
    });
    expect(withModelReasoning(map, "deepseek/deepseek-chat", undefined)).toBeUndefined();
  });

  it("reads the value for the requested model only", () => {
    const map = { "deepseek/deepseek-chat": "low" as const };

    expect(modelReasoning(map, deepseek, "deepseek-chat")).toBe("low");
    expect(modelReasoning(map, deepseek, "deepseek-reasoner")).toBeUndefined();
  });
});

describe("activateLocalModel", () => {
  it("moves the previous config into saved when the endpoint changes", () => {
    const next = activateLocalModel(modelOf(deepseek), "local", qwen);

    expect(next.local).toEqual(qwen);
    expect(next.saved).toEqual([deepseek]);
  });

  it("keeps per-model reasoning entries when switching providers", () => {
    const reasoning = { "deepseek/deepseek-chat": "high" as const };
    const next = activateLocalModel({ source: "local", local: deepseek, reasoning }, "local", qwen);

    expect(next.local).toEqual(qwen);
    expect(next.reasoning).toEqual(reasoning);
  });

  it("updates in place without duplicating when only the model id changes", () => {
    const next = activateLocalModel(modelOf(deepseek, [qwen]), "local", {
      ...deepseek,
      chatModel: "deepseek-reasoner",
    });

    expect(next.local).toEqual({ ...deepseek, chatModel: "deepseek-reasoner" });
    expect(next.saved).toEqual([qwen]);
  });

  it("removes the entry that becomes active and keeps the previous one", () => {
    const next = activateLocalModel(modelOf(deepseek, [qwen, moonshot]), "local", qwen);

    expect(next.local).toEqual(qwen);
    expect(next.saved).toEqual([deepseek, moonshot]);
  });

  it("does not save an empty config or duplicate identities", () => {
    const empty = activateLocalModel(
      { source: "cloud", local: { baseUrl: "", chatModel: "" } },
      "local",
      deepseek,
    );
    expect(empty.saved).toBeUndefined();

    const duplicated = activateLocalModel(modelOf(deepseek, [qwen, qwen]), "local", moonshot);
    expect(duplicated.saved).toEqual([deepseek, qwen]);
  });

  it("collapses custom endpoints into one entry because they share a single key", () => {
    const lmStudio: LocalModelConfig = {
      providerId: "custom",
      baseUrl: "http://127.0.0.1:1234/v1",
      chatModel: "local-model",
    };
    const ollama: LocalModelConfig = {
      providerId: "custom",
      baseUrl: "http://127.0.0.1:11434/v1",
      chatModel: "llama3",
    };

    expect(localModelIdentity(lmStudio)).toBe(localModelIdentity(ollama));

    // 换自定义端点等于改这一家的配置：旧条目被替换，而不是并排存两条。
    const next = activateLocalModel(modelOf(lmStudio, [ollama]), "local", {
      ...ollama,
      chatModel: "llama3:70b",
    });
    expect(next.local.chatModel).toBe("llama3:70b");
    expect(next.saved).toBeUndefined();
  });
});

describe("savedModelSummary", () => {
  it("uses the same provider identity as the key account", () => {
    expect(savedModelSummary(deepseek)).toEqual({
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
    });
    // 缺 providerId 时按端点反查，目录外端点收敛到 custom。
    expect(
      savedModelSummary({ baseUrl: "https://api.moonshot.cn/v1", chatModel: "kimi-k2" }).providerId,
    ).toBe("moonshot");
    expect(
      savedModelSummary({ baseUrl: "http://127.0.0.1:1234/v1", chatModel: "m" }).providerId,
    ).toBe("custom");
  });
});

describe("findSavedLocalModel", () => {
  it("matches a catalog entry by provider id and endpoint", () => {
    expect(
      findSavedLocalModel([qwen, deepseek], {
        providerId: "deepseek",
        baseUrl: "https://api.deepseek.com/v1/",
      }),
    ).toEqual(deepseek);
  });

  it("matches a custom entry by endpoint because custom shares one identity", () => {
    const lmStudio: LocalModelConfig = {
      providerId: "custom",
      baseUrl: "http://127.0.0.1:1234/v1",
      chatModel: "local-model",
    };
    const ollama: LocalModelConfig = {
      providerId: "custom",
      baseUrl: "http://127.0.0.1:11434/v1",
      chatModel: "llama3",
    };

    expect(
      findSavedLocalModel([lmStudio, ollama], {
        providerId: "custom",
        baseUrl: "http://127.0.0.1:11434/v1",
      }),
    ).toEqual(ollama);
  });

  it("returns undefined when the provider or endpoint does not match", () => {
    expect(
      findSavedLocalModel([deepseek], {
        providerId: "openai",
        baseUrl: "https://api.deepseek.com/v1",
      }),
    ).toBeUndefined();
    expect(
      findSavedLocalModel([qwen], {
        providerId: "qwen",
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1/other",
      }),
    ).toBeUndefined();
  });

  it("treats an unknown provider id as custom, matching the config normalizer", () => {
    const custom: LocalModelConfig = {
      providerId: "custom",
      baseUrl: "http://127.0.0.1:1234/v1",
      chatModel: "local-model",
    };
    expect(
      findSavedLocalModel([custom], {
        providerId: "removed-vendor",
        baseUrl: "http://127.0.0.1:1234/v1",
      }),
    ).toEqual(custom);
  });
});

describe("parseClientConfig model.saved", () => {
  function parse(saved: unknown) {
    return parseClientConfig({
      version: 1,
      model: { source: "local", local: deepseek, saved },
    });
  }

  it("keeps saved entries and infers their provider id", () => {
    const config = parse([{ baseUrl: "https://api.moonshot.cn/v1", chatModel: "kimi-k2" }]);

    expect(config.model.saved).toEqual([moonshot]);
  });

  it("drops entries that duplicate the active config, repeat, or stay empty", () => {
    const config = parse([
      deepseek,
      { ...deepseek },
      { baseUrl: "", chatModel: "" },
      moonshot,
      moonshot,
    ]);

    expect(config.model.saved).toEqual([moonshot]);
  });

  it("drops a second custom entry because both would read the same key", () => {
    const config = parseClientConfig({
      version: 1,
      model: {
        source: "local",
        local: {
          providerId: "custom",
          baseUrl: "http://127.0.0.1:1234/v1",
          chatModel: "lm-studio-model",
        },
        saved: [
          {
            providerId: "custom",
            baseUrl: "http://127.0.0.1:11434/v1",
            chatModel: "llama3",
          },
        ],
      },
    });

    expect(config.model.saved).toBeUndefined();
  });

  it("omits saved when nothing survives parsing", () => {
    const config = parse([]);

    expect(config.model).not.toHaveProperty("saved");
  });

  it("rejects a non-array saved list", () => {
    expect(() => parse("deepseek")).toThrow("model.saved 必须是数组");
  });

  it("rejects a non-object entry", () => {
    expect(() => parse(["deepseek"])).toThrow("model.saved 的条目必须是对象");
  });
});
