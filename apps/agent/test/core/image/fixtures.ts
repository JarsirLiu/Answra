/**
 * 图片测试素材：运行时合成的最小合法文件，避免把二进制样本提交进仓库。
 * 只覆盖解析与编解码需要的结构，不追求视觉质量。
 *
 * PNG 的 IDAT 用 zlib「存储块」（仅压缩头 + 原始数据 + Adler-32），
 * 不引入 node:zlib，保持测试素材与平台无关。
 */
import { deflateStore } from "./deflateStore";

const CRC_TABLE = buildCrcTable();

export interface Pixel {
  r: number;
  g: number;
  b: number;
  a?: number;
}

/** 生成合法 PNG；`pixel` 用于断言方向变换，缺省全白。 */
export function pngBytes({
  width,
  height,
  alpha = true,
  animated = false,
  pixel,
}: {
  width: number;
  height: number;
  alpha?: boolean;
  animated?: boolean;
  pixel?: (x: number, y: number) => Pixel;
}): Uint8Array {
  const channels = alpha ? 4 : 3;
  const raw = new Uint8Array(height * (1 + width * channels));
  for (let y = 0; y < height; y += 1) {
    const row = y * (1 + width * channels);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const color = pixel?.(x, y) ?? { r: 255, g: 255, b: 255, a: 255 };
      const offset = row + 1 + x * channels;
      raw[offset] = color.r;
      raw[offset + 1] = color.g;
      raw[offset + 2] = color.b;
      if (alpha) raw[offset + 3] = color.a ?? 255;
    }
  }
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width);
  headerView.setUint32(4, height);
  header[8] = 8;
  header[9] = alpha ? 6 : 2;
  const parts = [
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk("IHDR", header),
  ];
  if (animated) parts.push(chunk("acTL", new Uint8Array(8)));
  parts.push(chunk("IDAT", deflateStore(raw)), chunk("IEND", new Uint8Array(0)));
  return concat(parts);
}

/** 生成带 SOF0 的 JPEG 头；不包含实际图像数据。 */
export function jpegBytes(width: number, height: number): Uint8Array {
  const sof = new Uint8Array(15);
  const view = new DataView(sof.buffer);
  sof[0] = 8;
  view.setUint16(1, height);
  view.setUint16(3, width);
  sof[5] = 3;
  sof.set([1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0], 6);
  return concat([Uint8Array.of(0xff, 0xd8), segment(0xc0, sof)]);
}

/** 生成只含 APP1 Exif 的 JPEG，用于 orientation 解析。 */
export function jpegWithOrientation(orientation: number, littleEndian = true): Uint8Array {
  return concat([Uint8Array.of(0xff, 0xd8), exifSegment(orientation, littleEndian)]);
}

/** 把 APP1 Exif 插入真实 JPEG 的 SOI 之后，用于验证带方向的完整解码链路。 */
export function withJpegOrientation(jpeg: Uint8Array, orientation: number): Uint8Array {
  return concat([jpeg.subarray(0, 2), exifSegment(orientation, true), jpeg.subarray(2)]);
}

function exifSegment(orientation: number, littleEndian: boolean): Uint8Array {
  const tiff = new Uint8Array(26);
  const view = new DataView(tiff.buffer);
  tiff[0] = littleEndian ? 0x49 : 0x4d;
  tiff[1] = littleEndian ? 0x49 : 0x4d;
  view.setUint16(2, 42, littleEndian);
  view.setUint32(4, 8, littleEndian);
  view.setUint16(8, 1, littleEndian);
  view.setUint16(10, 0x0112, littleEndian);
  view.setUint16(12, 3, littleEndian);
  view.setUint32(14, 1, littleEndian);
  view.setUint16(18, orientation, littleEndian);
  return segment(0xe1, concat([Uint8Array.of(0x45, 0x78, 0x69, 0x66, 0, 0), tiff]));
}

export function webpVp8x({
  width,
  height,
  animated = false,
  alpha = false,
}: {
  width: number;
  height: number;
  animated?: boolean;
  alpha?: boolean;
}): Uint8Array {
  const data = new Uint8Array(10);
  data[0] = (animated ? 0x02 : 0) | (alpha ? 0x10 : 0);
  writeUint24Le(data, 4, width - 1);
  writeUint24Le(data, 7, height - 1);
  const body = concat([Uint8Array.of(0x56, 0x50, 0x38, 0x58), chunkSize(data.length), data]);
  return riff(body);
}

export function webpVp8l({
  width,
  height,
  alpha = false,
}: {
  width: number;
  height: number;
  alpha?: boolean;
}): Uint8Array {
  const bits = (width - 1) | ((height - 1) << 14) | ((alpha ? 1 : 0) << 28);
  const data = new Uint8Array(5);
  data[0] = 0x2f;
  new DataView(data.buffer).setUint32(1, bits, true);
  const body = concat([
    Uint8Array.of(0x56, 0x50, 0x38, 0x4c),
    chunkSize(data.length),
    data,
    new Uint8Array(5),
  ]);
  return riff(body);
}

/** 生成结构可遍历的 GIF；`frames > 1` 即动图，`payload` 用于撑大体积。 */
export function gifBytes({
  width,
  height,
  frames = 1,
  payloadBytes = 0,
}: {
  width: number;
  height: number;
  frames?: number;
  payloadBytes?: number;
}): Uint8Array {
  const parts: Uint8Array[] = [new TextEncoder().encode("GIF89a")];
  const screen = new Uint8Array(7);
  const view = new DataView(screen.buffer);
  view.setUint16(0, width, true);
  view.setUint16(2, height, true);
  parts.push(screen);
  for (let frame = 0; frame < frames; frame += 1) {
    const descriptor = new Uint8Array(10);
    descriptor[0] = 0x2c;
    const descriptorView = new DataView(descriptor.buffer);
    descriptorView.setUint16(5, width, true);
    descriptorView.setUint16(7, height, true);
    parts.push(descriptor, Uint8Array.of(0x02), ...subBlocks(Math.max(1, payloadBytes)));
  }
  parts.push(Uint8Array.of(0x3b));
  return concat(parts);
}

export function toDataUrl(mediaType: string, bytes: Uint8Array): string {
  return `data:${mediaType};base64,${Buffer.from(bytes).toString("base64")}`;
}

/** 入口测试用的合法小图：真实 PNG 头 + 像素，归一化会原样透传。 */
export function samplePngDataUrl(width = 32, height = 32): string {
  return toDataUrl("image/png", pngBytes({ width, height }));
}

function subBlocks(total: number): Uint8Array[] {
  const blocks: Uint8Array[] = [];
  let remaining = total;
  while (remaining > 0) {
    const size = Math.min(255, remaining);
    blocks.push(Uint8Array.of(size), new Uint8Array(size));
    remaining -= size;
  }
  blocks.push(Uint8Array.of(0));
  return blocks;
}

function riff(body: Uint8Array): Uint8Array {
  const out = concat([
    new TextEncoder().encode("RIFF"),
    chunkSize(0),
    new TextEncoder().encode("WEBP"),
    body,
  ]);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}

function chunkSize(size: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, size, true);
  return bytes;
}

function writeUint24Le(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >> 8) & 0xff;
  bytes[offset + 2] = (value >> 16) & 0xff;
}

function segment(marker: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + data.length);
  const view = new DataView(out.buffer);
  out[0] = 0xff;
  out[1] = marker;
  view.setUint16(2, data.length + 2);
  out.set(data, 4);
  return out;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let index = 0; index < 4; index += 1) out[4 + index] = type.charCodeAt(index);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function buildCrcTable(): Uint32Array {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
