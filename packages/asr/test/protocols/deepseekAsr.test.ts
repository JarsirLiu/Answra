import { describe, expect, it } from "vitest";
import { AsrProviderError } from "../../src/errors";
import { createDeepSeekAsrProvider } from "../../src/protocols/deepseekAsr";
import { jsonResponse, recordingFetch, sampleAudio } from "../support/recordingFetch";

const OPTIONS = {
  baseUrl: "https://api.deepseek.com/v1/",
  model: "deepseek-asr",
  apiKey: "secret-key",
};

describe("deepseekAsr protocol", () => {
  it("posts a WAV multipart to /tools/asr with Bearer auth and reads text", async () => {
    const recording = recordingFetch(() =>
      jsonResponse({ request_id: "req_1", text: "  上海今天天气怎么样？  ", duration_ms: 3200 }),
    );
    const provider = createDeepSeekAsrProvider({ ...OPTIONS, fetch: recording.fetch });

    const result = await provider.transcribe({ audio: sampleAudio(), language: "zh" });

    expect(result).toEqual({ text: "上海今天天气怎么样？" });
    const call = recording.calls[0];
    expect(call).toBeDefined();
    if (call === undefined) return;
    expect(call.url).toBe("https://api.deepseek.com/v1/tools/asr");
    expect(call.init.method).toBe("POST");
    expect((call.init.headers as Record<string, string>).Authorization).toBe("Bearer secret-key");
    const form = call.init.body as FormData;
    // 端点没有语种与模型参数：语言提示与 model 都不进请求体。
    expect(form.has("language")).toBe(false);
    expect(form.has("model")).toBe(false);
    const file = form.get("file");
    expect(file).toBeInstanceOf(Blob);
    expect((file as Blob).type).toBe("audio/wav");
    expect((file as Blob).size).toBe(44 + 32);
  });

  it("declares no language hint and the documented 8 MiB limit", () => {
    const provider = createDeepSeekAsrProvider(OPTIONS);

    expect(provider.capabilities.supportsLanguageHint).toBe(false);
    expect(provider.capabilities.languages).toEqual([]);
    expect(provider.capabilities.maxBytes).toBe(8 * 1024 * 1024);
  });

  it("maps HTTP statuses to stable error codes", async () => {
    const cases = [
      [400, "provider-error"],
      [401, "unauthorized"],
      [408, "timeout"],
      [413, "audio-too-long"],
      [429, "provider-unavailable"],
      [503, "provider-unavailable"],
      [504, "timeout"],
    ] as const;
    for (const [status, code] of cases) {
      const recording = recordingFetch(() => jsonResponse({ error: "nope" }, status));
      const provider = createDeepSeekAsrProvider({ ...OPTIONS, fetch: recording.fetch });
      await expect(provider.transcribe({ audio: sampleAudio() })).rejects.toMatchObject({
        code,
        status,
      });
    }
  });

  it("treats an empty transcript as silence but rejects a missing text field", async () => {
    const silence = recordingFetch(() => jsonResponse({ request_id: "req_1", text: "   " }));
    const silenceProvider = createDeepSeekAsrProvider({ ...OPTIONS, fetch: silence.fetch });
    await expect(silenceProvider.transcribe({ audio: sampleAudio() })).resolves.toEqual({
      text: "",
    });

    const malformed = recordingFetch(() => jsonResponse({ request_id: "req_1" }));
    const malformedProvider = createDeepSeekAsrProvider({
      ...OPTIONS,
      fetch: malformed.fetch,
    });
    await expect(malformedProvider.transcribe({ audio: sampleAudio() })).rejects.toBeInstanceOf(
      AsrProviderError,
    );
    await expect(malformedProvider.transcribe({ audio: sampleAudio() })).rejects.toMatchObject({
      code: "provider-error",
    });
  });

  it("rejects empty audio before touching the network", async () => {
    const recording = recordingFetch(() => jsonResponse({ text: "ok" }));
    const provider = createDeepSeekAsrProvider({ ...OPTIONS, fetch: recording.fetch });

    await expect(
      provider.transcribe({ audio: { pcm: new Uint8Array(0), sampleRate: 16_000, channels: 1 } }),
    ).rejects.toMatchObject({ code: "audio-too-short" });
    expect(recording.calls).toHaveLength(0);
  });
});
