import { describe, expect, it } from "vitest";
import { createAsrRecognizer } from "../src/recognizer";
import { createAsrProviderPort } from "../src/registry";
import { jsonResponse, recordingFetch, sampleAudio } from "./support/recordingFetch";

const OPTIONS = {
  baseUrl: "https://example.com/v1",
  model: "model",
  apiKey: "secret-key",
};

describe("ASR registry and recognizer", () => {
  it("constructs both registered protocols", () => {
    expect(createAsrProviderPort("openai-transcriptions", OPTIONS).capabilities.streaming).toBe(
      false,
    );
    expect(createAsrProviderPort("mimo-chat-audio", OPTIONS).capabilities.streaming).toBe(false);
  });

  it("fails closed on an unknown protocol", () => {
    expect(() => createAsrProviderPort("unknown" as never, OPTIONS)).toThrow("不支持的 ASR 协议");
  });

  it("exposes provider capabilities and delegates transcription to the strategy", async () => {
    const recording = recordingFetch(() => jsonResponse({ text: "via recognizer" }));
    const recognizer = createAsrRecognizer("openai-transcriptions", {
      ...OPTIONS,
      fetch: recording.fetch,
    });

    expect(recognizer.capabilities.maxBytes).toBeGreaterThan(0);
    await expect(recognizer.transcribe({ audio: sampleAudio() })).resolves.toEqual({
      text: "via recognizer",
    });
    expect(recording.calls).toHaveLength(1);
  });

  it("honors AbortSignal from the caller", async () => {
    const controller = new AbortController();
    controller.abort();
    // 真实 fetch 会遵守已取消的 signal；替身也必须模拟，否则测不到取消路径。
    const recording = recordingFetch(() => {
      if (controller.signal.aborted) throw new DOMException("aborted", "AbortError");
      return jsonResponse({ text: "never" });
    });
    const recognizer = createAsrRecognizer("openai-transcriptions", {
      ...OPTIONS,
      fetch: recording.fetch,
    });

    await expect(
      recognizer.transcribe({ audio: sampleAudio(), signal: controller.signal }),
    ).rejects.toMatchObject({ code: "cancelled" });
  });
});
