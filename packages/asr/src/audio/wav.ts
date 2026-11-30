/** 裸 PCM → RIFF/WAV（16-bit PCM、mono）。所有协议共用，不在 adapter 内重复实现。 */
import type { AsrAudioInput } from "../contracts";

const HEADER_BYTES = 44;
const BITS_PER_SAMPLE = 16;

export function encodeWavPcm16(audio: AsrAudioInput): Uint8Array {
  const bytesPerSample = BITS_PER_SAMPLE / 8;
  const blockAlign = audio.channels * bytesPerSample;
  const byteRate = audio.sampleRate * blockAlign;
  const buffer = new ArrayBuffer(HEADER_BYTES + audio.pcm.byteLength);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + audio.pcm.byteLength, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, audio.channels, true);
  view.setUint32(24, audio.sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, BITS_PER_SAMPLE, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, audio.pcm.byteLength, true);

  new Uint8Array(buffer).set(audio.pcm, HEADER_BYTES);
  return new Uint8Array(buffer);
}

function writeAscii(view: DataView, offset: number, value: string): void {
  for (let index = 0; index < value.length; index += 1) {
    view.setUint8(offset + index, value.charCodeAt(index));
  }
}
