import type { ClientConfig } from "@answra/config";
import type { ModelCredentialStore } from "@answra/credentials";
import { describe, expect, it } from "vitest";
import { createProviderModelCredentials } from "../../src/adapters/providerModelCredentials";

function localConfig(baseUrl: string, providerId?: string): ClientConfig {
  return {
    version: 1,
    model: {
      source: "local",
      local: {
        ...(providerId === undefined ? {} : { providerId }),
        baseUrl,
        chatModel: "m",
      },
    },
  };
}

function createHarness(initial: Record<string, string> = {}) {
  const keys = new Map(Object.entries(initial));
  let current: ClientConfig | null = null;
  const storeOf = (id: string): ModelCredentialStore => ({
    read: async () => keys.get(id) ?? null,
    write: async (value: string) => {
      keys.set(id, value);
    },
    clear: async () => {
      keys.delete(id);
    },
  });
  const credentials = createProviderModelCredentials({
    readConfig: async () => current,
    createCredential: storeOf,
    legacyCredential: storeOf("legacy"),
  });
  return {
    credentials,
    key: (id: string) => keys.get(id) ?? null,
    setConfig: (next: ClientConfig | null) => {
      current = next;
    },
  };
}

describe("createProviderModelCredentials", () => {
  it("reads the account of the provider currently saved in shared config", async () => {
    const harness = createHarness({ deepseek: "deepseek-key", legacy: "old-key" });
    harness.setConfig(localConfig("https://api.deepseek.com/v1", "deepseek"));

    await expect(harness.credentials.read()).resolves.toBe("deepseek-key");
  });

  it("infers the provider from the endpoint when the config omits the id", async () => {
    const harness = createHarness();
    harness.setConfig(localConfig("https://dashscope.aliyuncs.com/compatible-mode/v1"));

    await harness.credentials.write("qwen-key");

    expect(harness.key("qwen")).toBe("qwen-key");
    expect(harness.key("custom")).toBeNull();
  });

  it("falls back to the legacy single account without rewriting it", async () => {
    const harness = createHarness({ legacy: "old-key" });
    harness.setConfig(localConfig("http://127.0.0.1:1234/v1"));

    await expect(harness.credentials.read()).resolves.toBe("old-key");
    expect(harness.key("custom")).toBeNull();
  });

  it("prefers the current provider key over the legacy account", async () => {
    const harness = createHarness({ custom: "current-key", legacy: "old-key" });
    harness.setConfig(localConfig("http://127.0.0.1:1234/v1"));

    await expect(harness.credentials.read()).resolves.toBe("current-key");
  });

  it("clears only the current provider account", async () => {
    const harness = createHarness({ deepseek: "deepseek-key", qwen: "qwen-key" });
    harness.setConfig(localConfig("https://api.deepseek.com/v1", "deepseek"));

    await harness.credentials.clear();

    expect(harness.key("deepseek")).toBeNull();
    expect(harness.key("qwen")).toBe("qwen-key");
  });
});
