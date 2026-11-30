/** 记录请求的 fetch 替身：断言 wire 格式，不触网。 */
export interface RecordedCall {
  readonly url: string;
  readonly init: RequestInit;
}

export interface RecordingFetch {
  readonly fetch: typeof fetch;
  readonly calls: RecordedCall[];
}

export function recordingFetch(respond: (call: RecordedCall) => Response): RecordingFetch {
  const calls: RecordedCall[] = [];
  const impl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const call: RecordedCall = { url: String(input), init: init ?? {} };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { fetch: impl, calls };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** 一段可辨认的 16 kHz mono PCM 输入；每个采样值为递增的小整数。 */
export function samplePcm(byteLength = 32): Uint8Array {
  const pcm = new Uint8Array(byteLength);
  for (let index = 0; index < byteLength; index += 1) pcm[index] = index % 256;
  return pcm;
}

export function sampleAudio() {
  return { pcm: samplePcm(), sampleRate: 16_000, channels: 1 as const };
}
