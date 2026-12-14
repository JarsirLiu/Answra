/**
 * 最小 PNG 编解码：只覆盖素材处理需要的子集，避免为一次性的抠图引入图像库依赖。
 * 解码支持 8/16 位、灰度 / RGB / RGBA / 调色板、非隔行；
 * 编码固定输出 8 位 RGBA（过滤器 0）。
 */
import { deflateSync, inflateSync } from "node:zlib";

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/** @returns {{width: number, height: number, data: Uint8Array}} data 为 RGBA8 */
export function decodePng(buffer) {
  for (let i = 0; i < SIGNATURE.length; i += 1) {
    if (buffer[i] !== SIGNATURE[i]) throw new Error("不是 PNG 文件");
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  let palette = null;
  let transparency = null;
  const idat = [];

  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;

    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error("不支持隔行 PNG");
    } else if (type === "PLTE") {
      palette = data;
    } else if (type === "tRNS") {
      transparency = data;
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
  }

  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`不支持的 PNG 色彩类型 ${colorType}`);
  if (bitDepth !== 8 && bitDepth !== 16) throw new Error(`不支持的位深 ${bitDepth}`);

  const bytesPerSample = bitDepth / 8;
  const bytesPerPixel = channels * bytesPerSample;
  const stride = width * bytesPerPixel;
  const raw = inflateSync(Buffer.concat(idat));

  const px = new Uint8Array(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const lineIn = y * (stride + 1) + 1;
    const lineOut = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const value = raw[lineIn + x];
      const left = x >= bytesPerPixel ? px[lineOut + x - bytesPerPixel] : 0;
      const up = y > 0 ? px[lineOut - stride + x] : 0;
      const upLeft = y > 0 && x >= bytesPerPixel ? px[lineOut - stride + x - bytesPerPixel] : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) predicted = paeth(left, up, upLeft);
      px[lineOut + x] = (value + predicted) & 0xff;
    }
  }

  const sample = (line, index) => (bitDepth === 16 ? px[line + index * 2] : px[line + index]);

  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const line = y * stride;
    for (let x = 0; x < width; x += 1) {
      const target = (y * width + x) * 4;
      if (colorType === 6) {
        out[target] = sample(line, x * 4);
        out[target + 1] = sample(line, x * 4 + 1);
        out[target + 2] = sample(line, x * 4 + 2);
        out[target + 3] = sample(line, x * 4 + 3);
      } else if (colorType === 2) {
        out[target] = sample(line, x * 3);
        out[target + 1] = sample(line, x * 3 + 1);
        out[target + 2] = sample(line, x * 3 + 2);
        out[target + 3] = 255;
      } else if (colorType === 4) {
        const gray = sample(line, x * 2);
        out[target] = gray;
        out[target + 1] = gray;
        out[target + 2] = gray;
        out[target + 3] = sample(line, x * 2 + 1);
      } else if (colorType === 0) {
        const gray = sample(line, x);
        out[target] = gray;
        out[target + 1] = gray;
        out[target + 2] = gray;
        out[target + 3] = 255;
      } else {
        const index = sample(line, x);
        out[target] = palette[index * 3];
        out[target + 1] = palette[index * 3 + 1];
        out[target + 2] = palette[index * 3 + 2];
        out[target + 3] = transparency && index < transparency.length ? transparency[index] : 255;
      }
    }
  }

  return { width, height, data: out };
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed) >>> 0);
  return Buffer.concat([length, typed, crc]);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from(SIGNATURE),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
