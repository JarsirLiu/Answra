import { describe, expect, it } from "vitest";
import { encodeWavPcm16 } from "../../src/audio/wav";
import { sampleAudio } from "../support/recordingFetch";

describe("encodeWavPcm16", () => {
  it("writes a 44-byte RIFF/WAVE header for 16 kHz mono PCM16", () => {
    const input = sampleAudio();
    const wav = encodeWavPcm16(input);
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    const ascii = (offset: number, length: number) =>
      String.fromCharCode(...Array.from({ length }, (_, index) => view.getUint8(offset + index)));

    expect(wav.byteLength).toBe(44 + input.pcm.byteLength);
    expect(ascii(0, 4)).toBe("RIFF");
    expect(ascii(8, 4)).toBe("WAVE");
    expect(ascii(12, 4)).toBe("fmt ");
    expect(ascii(36, 4)).toBe("data");
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint16(34, true)).toBe(16); // bits per sample
    expect(view.getUint32(40, true)).toBe(input.pcm.byteLength);
  });

  it("keeps the PCM payload byte-for-byte after the header", () => {
    const input = sampleAudio();
    const wav = encodeWavPcm16(input);

    expect(Array.from(wav.subarray(44))).toEqual(Array.from(input.pcm));
  });
});
