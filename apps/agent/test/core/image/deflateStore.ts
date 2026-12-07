/**
 * zlib「存储块」编码：只做容器与校验，不压缩。
 *
 * 测试素材只需要合法 zlib 流让解码器能读；用存储块可以完全脱离 node:zlib，
 * 让 fixture 在任意运行时可用。zlib 头 0x78 0x01 的校验满足 (CMF<<8|FLG)%31===0。
 */
export function deflateStore(raw: Uint8Array): Uint8Array {
  const blocks: Uint8Array[] = [Uint8Array.of(0x78, 0x01)];
  let offset = 0;
  do {
    const size = Math.min(65_535, raw.length - offset);
    const final = offset + size >= raw.length;
    const header = Uint8Array.of(
      final ? 1 : 0,
      size & 0xff,
      (size >> 8) & 0xff,
      ~size & 0xff,
      (~size >> 8) & 0xff,
    );
    blocks.push(header, raw.subarray(offset, offset + size));
    offset += size;
  } while (offset < raw.length);
  blocks.push(adler32(raw));
  return concat(blocks);
}

function adler32(bytes: Uint8Array): Uint8Array {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65_521;
    b = (b + a) % 65_521;
  }
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, ((b << 16) | a) >>> 0);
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
