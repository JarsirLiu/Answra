import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { type ClientConfig, readClientConfig, writeClientConfig } from "@answra/config";
import { afterEach, describe, expect, it } from "vitest";
import { createSharedModelStore } from "../../src/adapters/sharedModelStore";
import { ModelSettingsService } from "../../src/model/settingsService";

const directories: string[] = [];

async function tempConfigPath(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "answra-cli-model-"));
  directories.push(directory);
  return path.join(directory, "config.json");
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** 桌面完整配置：语音两段都配好了 provider，模型段留空。 */
function desktopConfig(): ClientConfig {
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

describe("cli model saving on a shared config file", () => {
  it("keeps the configured tts and asr providers when saving a model", async () => {
    // 桌面与 CLI 共用一个 config.json：CLI 改模型不能动桌面的语音设置。
    const filePath = await tempConfigPath();
    const original = desktopConfig();
    await writeClientConfig(filePath, original);

    const settings = new ModelSettingsService(createSharedModelStore(filePath));
    await settings.addLocal({
      baseUrl: "https://api.deepseek.com/v1",
      chatModel: "deepseek-chat",
    });

    const saved = await readClientConfig(filePath);
    expect(saved?.tts).toEqual(original.tts);
    expect(saved?.asr).toEqual(original.asr);
    expect(saved?.answer).toEqual(original.answer);
    expect(saved?.model).toEqual({
      source: "local",
      local: {
        providerId: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        chatModel: "deepseek-chat",
      },
    });
  });

  it("rewrites only known fields, so unknown ones are dropped", async () => {
    // 已知限制：写回前会按当前 schema 全量归一，未来版本新增的字段会被旧版
    // CLI 抹掉。这里把行为钉死；若将来保留未知字段，这条测试需要同步更新。
    const filePath = await tempConfigPath();
    const original = desktopConfig();
    const tts = original.tts?.provider;
    await writeFile(
      filePath,
      JSON.stringify({
        ...original,
        tts: { provider: { ...tts, strategy: "sentence" } },
        future: { enabled: true },
      }),
      "utf8",
    );

    const settings = new ModelSettingsService(createSharedModelStore(filePath));
    await settings.addLocal({
      baseUrl: "https://api.deepseek.com/v1",
      chatModel: "deepseek-chat",
    });

    const saved = await readClientConfig(filePath);
    expect(saved?.tts?.provider).toEqual(tts);
    expect(saved).not.toHaveProperty("future");
    expect(saved?.tts?.provider).not.toHaveProperty("strategy");
  });
});
