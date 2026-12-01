import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ModelCredentialStore } from "@answra/credentials";
import { afterEach, describe, expect, it } from "vitest";
import { AsrSettingsStore } from "../src/main/asr/asrSettingsStore";
import { TtsSettingsStore } from "../src/main/tts/ttsSettingsStore";

const temporaryDirs: string[] = [];

async function createConfigPath(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "answra-voice-settings-"));
  temporaryDirs.push(root);
  const configPath = path.join(root, "config.json");
  await mkdir(path.dirname(configPath), { recursive: true });
  return configPath;
}

function memoryCredential(): ModelCredentialStore {
  return { read: async () => null, write: async () => {}, clear: async () => {} };
}

/** 桌面完整配置：三个设置域都已有值。 */
function configWithEverySection() {
  return {
    version: 1,
    model: {
      source: "local",
      local: {
        providerId: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        chatModel: "deepseek-chat",
        answerModel: "deepseek-vl",
      },
    },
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

async function writeConfig(configPath: string, config: object): Promise<void> {
  await writeFile(configPath, JSON.stringify(config), "utf8");
}

async function readConfig(configPath: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(configPath, "utf8"));
}

afterEach(async () => {
  await Promise.all(
    temporaryDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("TtsSettingsStore", () => {
  it("keeps model, asr and answer when saving tts settings", async () => {
    const configPath = await createConfigPath();
    const original = configWithEverySection();
    await writeConfig(configPath, original);
    const store = new TtsSettingsStore({ configPath, createCredential: memoryCredential });

    await store.save({
      provider: {
        id: "openai-tts",
        label: "OpenAI TTS",
        protocol: "openai-compatible",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o-mini-tts",
        voice: "alloy",
      },
    });

    const saved = await readConfig(configPath);
    expect(saved.model).toEqual(original.model);
    expect(saved.asr).toEqual(original.asr);
    expect(saved.answer).toEqual(original.answer);
    expect(saved.tts).toMatchObject({ provider: { id: "openai-tts", model: "gpt-4o-mini-tts" } });
  });
});

describe("AsrSettingsStore", () => {
  it("keeps model, tts and answer when saving asr settings", async () => {
    const configPath = await createConfigPath();
    const original = configWithEverySection();
    await writeConfig(configPath, original);
    const store = new AsrSettingsStore({ configPath, createCredential: memoryCredential });

    await store.save({
      provider: {
        id: "openai-asr",
        label: "OpenAI ASR",
        protocol: "openai-transcriptions",
        baseUrl: "https://api.openai.com/v1",
        model: "whisper-1",
      },
    });

    const saved = await readConfig(configPath);
    expect(saved.model).toEqual(original.model);
    expect(saved.tts).toEqual(original.tts);
    expect(saved.answer).toEqual(original.answer);
    expect(saved.asr).toMatchObject({ provider: { id: "openai-asr", model: "whisper-1" } });
  });
});
