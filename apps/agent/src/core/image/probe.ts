/**
 * 只凭文件头识别图片格式、尺寸与动图/透明信息，不依赖解码器。
 *
 * 用途：
 * - 解码前拦图片炸弹（像素数上限）；
 * - 归一化时判断是否可以直接透传，避免为了量尺寸而解码大图；
 * - read 工具图片分支识别媒体类型，不看扩展名。
 *
 * 解析失败返回 `undefined`，由调用方决定错误文案；这里不抛业务错误。
 */

export type ImageFormat = "png" | "jpeg" | "webp" | "gif";

export interface ImageProbe {
  format: ImageFormat;
  width: number;
  height: number;
  /** 动图（APNG、GIF 多帧、animated WebP）；动图不重编码。 */
  animated: boolean;
  /** 带透明通道（PNG alpha、WebP alpha）；决定是否优先 PNG。 */
  hasAlpha: boolean;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const GIF_SIGNATURES = ["GIF87a", "GIF89a"] as const;

export function probeImage(bytes: Uint8Array): ImageProbe | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (hasPngSignature(bytes)) return probePng(bytes, view);
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return probeJpeg(bytes, view);
  if (hasAscii(bytes, 0, "RIFF") && hasAscii(bytes, 8, "WEBP")) return probeWebp(bytes, view);
  if (GIF_SIGNATURES.some((signature) => hasAscii(bytes, 0, signature)))
    return probeGif(bytes, view);
  return undefined;
}

function probePng(bytes: Uint8Array, view: DataView): ImageProbe | undefined {
  let offset = PNG_SIGNATURE.length;
  let width = 0;
  let height = 0;
  let colorType = -1;
  let animated = false;
  while (offset + 8 <= bytes.byteLength) {
    const length = view.getUint32(offset);
    const type = readAscii(bytes, offset + 4, 4);
    const data = offset + 8;
    if (type === "IHDR" && length >= 13 && data + 13 <= bytes.byteLength) {
      width = view.getUint32(data);
      height = view.getUint32(data + 4);
      colorType = bytes[data + 9] ?? -1;
    } else if (type === "acTL") {
      animated = true;
    }
    if (type === "IDAT" || type === "IEND") break;
    if (length > bytes.byteLength) return undefined;
    offset = data + length + 4;
  }
  if (width <= 0 || height <= 0) return undefined;
  return {
    format: "png",
    width,
    height,
    animated,
    hasAlpha: colorType === 4 || colorType === 6,
  };
}

function probeJpeg(bytes: Uint8Array, view: DataView): ImageProbe | undefined {
  let offset = 2;
  while (offset + 4 <= bytes.byteLength) {
    if (bytes[offset] !== 0xff) return undefined;
    const marker = bytes[offset + 1] ?? 0;
    // 填充字节与无长度段
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = view.getUint16(offset + 2);
    if (length < 2) return undefined;
    if (isStartOfFrame(marker)) {
      if (offset + 9 > bytes.byteLength) return undefined;
      const height = view.getUint16(offset + 5);
      const width = view.getUint16(offset + 7);
      if (width <= 0 || height <= 0) return undefined;
      return { format: "jpeg", width, height, animated: false, hasAlpha: false };
    }
    offset += 2 + length;
  }
  return undefined;
}

/** SOF0–SOF15，排除 DHT(C4)、JPG(C8)、DAC(CC)。 */
function isStartOfFrame(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function probeWebp(bytes: Uint8Array, view: DataView): ImageProbe | undefined {
  if (bytes.byteLength < 30) return undefined;
  const chunk = readAscii(bytes, 12, 4);
  if (chunk === "VP8X") {
    const flags = bytes[20] ?? 0;
    return {
      format: "webp",
      width: 1 + readUint24Le(bytes, 24),
      height: 1 + readUint24Le(bytes, 27),
      animated: (flags & 0x02) !== 0,
      hasAlpha: (flags & 0x10) !== 0,
    };
  }
  if (chunk === "VP8L") {
    const bits = view.getUint32(21, true);
    return {
      format: "webp",
      width: (bits & 0x3fff) + 1,
      height: ((bits >>> 14) & 0x3fff) + 1,
      animated: false,
      hasAlpha: ((bits >>> 28) & 0x01) === 1,
    };
  }
  if (chunk === "VP8 ") {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return undefined;
    return {
      format: "webp",
      width: view.getUint16(26, true) & 0x3fff,
      height: view.getUint16(28, true) & 0x3fff,
      animated: false,
      hasAlpha: false,
    };
  }
  return undefined;
}

function probeGif(bytes: Uint8Array, view: DataView): ImageProbe | undefined {
  if (bytes.byteLength < 13) return undefined;
  const width = view.getUint16(6, true);
  const height = view.getUint16(8, true);
  if (width <= 0 || height <= 0) return undefined;
  const packed = bytes[10] ?? 0;
  let offset = 13;
  if ((packed & 0x80) !== 0) offset += 3 * 2 ** ((packed & 0x07) + 1);
  let frames = 0;
  while (offset < bytes.byteLength) {
    const block = bytes[offset];
    if (block === 0x3b) break;
    if (block === 0x21) {
      offset = skipSubBlocks(bytes, offset + 2);
    } else if (block === 0x2c) {
      frames += 1;
      const localPacked = bytes[offset + 9] ?? 0;
      offset += 10;
      if ((localPacked & 0x80) !== 0) offset += 3 * 2 ** ((localPacked & 0x07) + 1);
      offset = skipSubBlocks(bytes, offset + 1);
    } else {
      return undefined;
    }
    if (offset < 0) return undefined;
  }
  return { format: "gif", width, height, animated: frames > 1, hasAlpha: false };
}

/** 返回下一个块的起点；遇 0 长度子块结束。越界返回 -1。 */
function skipSubBlocks(bytes: Uint8Array, start: number): number {
  let offset = start;
  while (offset < bytes.byteLength) {
    const size = bytes[offset] ?? 0;
    offset += 1;
    if (size === 0) return offset;
    offset += size;
  }
  return -1;
}

function hasPngSignature(bytes: Uint8Array): boolean {
  return PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

function hasAscii(bytes: Uint8Array, offset: number, expected: string): boolean {
  return readAscii(bytes, offset, expected.length) === expected;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let text = "";
  for (let index = 0; index < length; index += 1) {
    const byte = bytes[offset + index];
    if (byte === undefined) return "";
    text += String.fromCharCode(byte);
  }
  return text;
}

function readUint24Le(bytes: Uint8Array, offset: number): number {
  const b0 = bytes[offset] ?? 0;
  const b1 = bytes[offset + 1] ?? 0;
  const b2 = bytes[offset + 2] ?? 0;
  return b0 | (b1 << 8) | (b2 << 16);
}
