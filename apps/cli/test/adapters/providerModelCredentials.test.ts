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
    expect(harness.key("legacy")).toBe("old-key");
  });

  it("infers the provider from the endpoint when the config omits the id", async () => {
    const harness = createHarness();
    harness.setConfig(localConfig("https://dashscope.aliyuncs.com/compatible-mode/v1"));

    await harness.credentials.write("qwen-key");

    expect(harness.key("qwen")).toBe("qwen-key");
    expect(harness.key("custom")).toBeNull();
  });

  it("migrates the legacy account to the current provider and removes the legacy entry", async () => {
    const harness = createHarness({ legacy: "old-key" });
    harness.setConfig(localConfig("http://127.0.0.1:1234/v1"));

    await expect(harness.credentials.read()).resolves.toBe("old-key");

    expect(harness.key("custom")).toBe("old-key");
    expect(harness.key("legacy")).toBeNull();
  });

  it("clears the current provider account and the legacy account", async () => {
    const harness = createHarness({ deepseek: "deepseek-key", qwen: "qwen-key", legacy: "old" });
    harness.setConfig(localConfig("https://api.deepseek.com/v1", "deepseek"));

    await harness.credentials.clear();

    expect(harness.key("deepseek")).toBeNull();
    expect(harness.key("qwen")).toBe("qwen-key");
    expect(harness.key("legacy")).toBeNull();
  });

  it("reports and migrates the legacy key only for the current provider", async () => {
    const harness = createHarness({ legacy: "old-key" });
    harness.setConfig(localConfig("https://api.deepseek.com/v1", "deepseek"));

    await expect(harness.credentials.has("deepseek")).resolves.toBe(true);
    await expect(harness.credentials.has("qwen")).resolves.toBe(false);

    expect(harness.key("deepseek")).toBe("old-key");
    expect(harness.key("legacy")).toBeNull();
  });

  it("does not let a cleared current provider fall back to the legacy key", async () => {
    const harness = createHarness({ legacy: "old-key" });
    harness.setConfig(localConfig("https://api.deepseek.com/v1", "deepseek"));

    await harness.credentials.set("deepseek", "");

    await expect(harness.credentials.read()).resolves.toBeNull();
    await expect(harness.credentials.has("deepseek")).resolves.toBe(false);
    expect(harness.key("legacy")).toBeNull();
  });

  it("keeps the legacy key when another provider is cleared", async () => {
    const harness = createHarness({ legacy: "old-key" });
    harness.setConfig(localConfig("https://api.deepseek.com/v1", "deepseek"));

    await harness.credentials.set("qwen", "");

    expect(harness.key("legacy")).toBe("old-key");
  });

  it("clears the legacy account once the current provider has a key", async () => {
    const harness = createHarness({ legacy: "old-key" });
    harness.setConfig(localConfig("https://api.deepseek.com/v1", "deepseek"));

    await harness.credentials.set("deepseek", "new-key");

    expect(harness.key("deepseek")).toBe("new-key");
    expect(harness.key("legacy")).toBeNull();
  });
});
