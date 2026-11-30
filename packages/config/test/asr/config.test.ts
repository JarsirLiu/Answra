import { describe, expect, it } from "vitest";
import { defaultClientAsrConfig, parseClientAsrConfig } from "../../src/asr";
import { parseClientConfig } from "../../src/store";

function baseConfig() {
  return { version: 1, model: { source: "cloud", local: { baseUrl: "", chatModel: "" } } };
}

describe("ASR shared config", () => {
  it("defaults to no provider (local) when the section is absent", () => {
    expect(defaultClientAsrConfig()).toEqual({ provider: null });
    expect(parseClientConfig(baseConfig()).asr).toBeUndefined();
  });

  it("parses a provider without ever reading a key", () => {
    const parsed = parseClientAsrConfig({
      provider: {
        id: "mimo",
        label: "MiMo ASR",
        protocol: "mimo-chat-audio",
        baseUrl: "https://api.xiaomimimo.com/v1",
        model: "mimo-v2.5-asr",
      },
    });

    expect(parsed).toEqual({
      provider: {
        id: "mimo",
        label: "MiMo ASR",
        protocol: "mimo-chat-audio",
        baseUrl: "https://api.xiaomimimo.com/v1",
        model: "mimo-v2.5-asr",
      },
    });
  });

  it("ignores a legacy mode field and stays round-trippable", () => {
    const config = parseClientConfig({
      ...baseConfig(),
      asr: {
        mode: "cloud",
        provider: {
          id: "openai",
          label: "OpenAI",
          protocol: "openai-transcriptions",
          baseUrl: "https://api.openai.com/v1",
          model: "whisper-1",
        },
      },
    });

    expect(config.asr).toEqual({
      provider: {
        id: "openai",
        label: "OpenAI",
        protocol: "openai-transcriptions",
        baseUrl: "https://api.openai.com/v1",
        model: "whisper-1",
      },
    });
    expect(parseClientConfig(config).asr).toEqual(config.asr);
  });

  it("rejects unsupported protocols and provider ids", () => {
    const provider = {
      id: "mimo",
      label: "MiMo",
      protocol: "mimo-chat-audio",
      baseUrl: "https://api.xiaomimimo.com/v1",
      model: "mimo-v2.5-asr",
    };
    expect(() => parseClientAsrConfig({ provider: { ...provider, protocol: "whisper" } })).toThrow(
      "asr.provider.protocol",
    );
    expect(() => parseClientAsrConfig({ provider: { ...provider, id: "Bad ID" } })).toThrow(
      "asr.provider.id",
    );
  });
});
