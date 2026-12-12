import { describe, expect, it } from "vitest";
import { AsrProviderError } from "../../src/errors";
import { createOpenAiTranscriptionsProvider } from "../../src/protocols/openAiTranscriptions";
import { jsonResponse, recordingFetch, sampleAudio } from "../support/recordingFetch";

const OPTIONS = {
  baseUrl: "https://example.com/v1/",
  model: "whisper-1",
  apiKey: "secret-key",
};

describe("openAiTranscriptions protocol", () => {
  it("posts a WAV multipart with Bearer auth and reads text", async () => {
    const recording = recordingFetch(() => jsonResponse({ text: "  你好世界  " }));
    const provider = createOpenAiTranscriptionsProvider({ ...OPTIONS, fetch: recording.fetch });

    const result = await provider.transcribe({ audio: sampleAudio(), language: "zh" });

    expect(result).toEqual({ text: "你好世界" });
    const call = recording.calls[0];
    expect(call).toBeDefined();
    if (call === undefined) return;
    expect(call.url).toBe("https://example.com/v1/audio/transcriptions");
    expect(call.init.method).toBe("POST");
    expect((call.init.headers as Record<string, string>).Authorization).toBe("Bearer secret-key");
    const form = call.init.body as FormData;
    expect(form.get("model")).toBe("whisper-1");
    expect(form.get("language")).toBe("zh");
    expect(form.get("response_format")).toBe("json");
    const file = form.get("file");
    expect(file).toBeInstanceOf(Blob);
    expect((file as Blob).type).toBe("audio/wav");
    expect((file as Blob).size).toBe(44 + 32);
  });

  it("omits language when not supplied", async () => {
    const recording = recordingFetch(() => jsonResponse({ text: "ok" }));
    const provider = createOpenAiTranscriptionsProvider({ ...OPTIONS, fetch: recording.fetch });

    await provider.transcribe({ audio: sampleAudio() });

    const form = recording.calls[0]?.init.body as FormData;
    expect(form.has("language")).toBe(false);
  });

  it("maps HTTP statuses to stable error codes", async () => {
    const cases = [
      [401, "unauthorized"],
      [408, "timeout"],
      [413, "audio-too-long"],
      [429, "provider-unavailable"],
      [503, "provider-unavailable"],
      [400, "provider-error"],
    ] as const;
    for (const [status, code] of cases) {
      const recording = recordingFetch(() => jsonResponse({ error: "nope" }, status));
      const provider = createOpenAiTranscriptionsProvider({ ...OPTIONS, fetch: recording.fetch });
      await expect(provider.transcribe({ audio: sampleAudio() })).rejects.toMatchObject({ code });
    }
  });

  it("treats an empty transcript as silence but rejects a missing text field", async () => {
    const silence = recordingFetch(() => jsonResponse({ text: "   " }));
    const silenceProvider = createOpenAiTranscriptionsProvider({
      ...OPTIONS,
      fetch: silence.fetch,
    });
    await expect(silenceProvider.transcribe({ audio: sampleAudio() })).resolves.toEqual({
      text: "",
    });

    const malformed = recordingFetch(() => jsonResponse({ ok: true }));
    const malformedProvider = createOpenAiTranscriptionsProvider({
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
    const provider = createOpenAiTranscriptionsProvider({ ...OPTIONS, fetch: recording.fetch });

    await expect(
      provider.transcribe({ audio: { pcm: new Uint8Array(0), sampleRate: 16_000, channels: 1 } }),
    ).rejects.toMatchObject({ code: "audio-too-short" });
    expect(recording.calls).toHaveLength(0);
  });
});
