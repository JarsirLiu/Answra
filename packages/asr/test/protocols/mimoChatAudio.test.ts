import { describe, expect, it } from "vitest";
import { createMimoChatAudioProvider } from "../../src/protocols/mimoChatAudio";
import { jsonResponse, recordingFetch, sampleAudio } from "../support/recordingFetch";

const OPTIONS = {
  baseUrl: "https://api.xiaomimimo.com/v1",
  model: "mimo-v2.5-asr",
  apiKey: "secret-key",
};

interface CapturedMimoBody {
  model: string;
  asr_options: { language: string };
  messages: Array<{ content: Array<{ type: string; input_audio: { data: string } }> }>;
}

function readBody(call: { init: RequestInit }): CapturedMimoBody {
  return JSON.parse(String(call.init.body)) as CapturedMimoBody;
}

describe("mimoChatAudio protocol", () => {
  it("posts chat/completions with api-key header and a WAV Data URL", async () => {
    const recording = recordingFetch(() =>
      jsonResponse({ choices: [{ message: { content: "  这是一段转录  " } }] }),
    );
    const provider = createMimoChatAudioProvider({ ...OPTIONS, fetch: recording.fetch });

    const result = await provider.transcribe({ audio: sampleAudio(), language: "zh" });

    expect(result).toEqual({ text: "这是一段转录" });
    const call = recording.calls[0];
    expect(call).toBeDefined();
    if (call === undefined) return;
    expect(call.url).toBe("https://api.xiaomimimo.com/v1/chat/completions");
    const headers = call.init.headers as Record<string, string>;
    expect(headers["api-key"]).toBe("secret-key");
    expect(headers["Content-Type"]).toBe("application/json");

    const body = readBody(call);
    expect(body.model).toBe("mimo-v2.5-asr");
    expect(body.asr_options).toEqual({ language: "zh" });
    const content = body.messages[0]?.content[0];
    expect(content).toBeDefined();
    if (content === undefined) return;
    expect(content.type).toBe("input_audio");
    expect(content.input_audio.data).toMatch(/^data:audio\/wav;base64,/);
  });

  it("defaults language to auto", async () => {
    const recording = recordingFetch(() =>
      jsonResponse({ choices: [{ message: { content: "ok" } }] }),
    );
    const provider = createMimoChatAudioProvider({ ...OPTIONS, fetch: recording.fetch });

    await provider.transcribe({ audio: sampleAudio() });

    const call = recording.calls[0];
    expect(call).toBeDefined();
    if (call === undefined) return;
    expect(readBody(call).asr_options).toEqual({ language: "auto" });
  });

  it("accepts the documented-shaped response and two fallback shapes", async () => {
    const payloads = [
      { choices: [{ message: { content: "正文" } }] },
      { choices: [{ message: { content: [{ type: "text", text: "数组形态" }] } }] },
      { choices: [{ text: "直连字段" }] },
    ];
    for (const payload of payloads) {
      const recording = recordingFetch(() => jsonResponse(payload));
      const provider = createMimoChatAudioProvider({ ...OPTIONS, fetch: recording.fetch });
      const result = await provider.transcribe({ audio: sampleAudio() });
      expect(result.text).not.toBe("");
    }
  });

  it("maps HTTP statuses to stable error codes", async () => {
    for (const [status, code] of [
      [401, "unauthorized"],
      [429, "provider-unavailable"],
      [413, "audio-too-long"],
      [500, "provider-unavailable"],
    ] as const) {
      const recording = recordingFetch(() => jsonResponse({ error: "nope" }, status));
      const provider = createMimoChatAudioProvider({ ...OPTIONS, fetch: recording.fetch });
      await expect(provider.transcribe({ audio: sampleAudio() })).rejects.toMatchObject({ code });
    }
  });

  it("treats a matched but empty transcript as silence", async () => {
    const recording = recordingFetch(() =>
      jsonResponse({ choices: [{ message: { content: "   " } }] }),
    );
    const provider = createMimoChatAudioProvider({ ...OPTIONS, fetch: recording.fetch });

    await expect(provider.transcribe({ audio: sampleAudio() })).resolves.toEqual({ text: "" });
  });

  it("fails closed when no transcript shape matches", async () => {
    const recording = recordingFetch(() => jsonResponse({ choices: [] }));
    const provider = createMimoChatAudioProvider({ ...OPTIONS, fetch: recording.fetch });

    await expect(provider.transcribe({ audio: sampleAudio() })).rejects.toMatchObject({
      code: "provider-error",
    });
  });
});
