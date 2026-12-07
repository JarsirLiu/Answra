/**
 * 读取 JPEG 的 EXIF orientation（1–8），供重编码前摆正方向。
 *
 * photon 解码不会应用 EXIF，手机照片不处理就会躺倒；这里只做解析，
 * 方向变换由 `transform.applyOrientation` 按原始像素重排，避免二次插值。
 */

/** 返回 1–8；没有 EXIF、非 JPEG 或结构异常时返回 1（不旋转）。 */
export function jpegOrientation(bytes: Uint8Array): number {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  while (offset + 4 <= bytes.byteLength) {
    if (bytes[offset] !== 0xff) return 1;
    const marker = bytes[offset + 1] ?? 0;
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = view.getUint16(offset + 2);
    if (length < 2) return 1;
    if (marker === 0xe1 && isExifHeader(bytes, offset + 4)) {
      return readOrientation(bytes, view, offset + 10);
    }
    if (marker === 0xda) return 1; // 进入图像数据，不再有 EXIF
    offset += 2 + length;
  }
  return 1;
}

function isExifHeader(bytes: Uint8Array, offset: number): boolean {
  return (
    bytes[offset] === 0x45 &&
    bytes[offset + 1] === 0x78 &&
    bytes[offset + 2] === 0x69 &&
    bytes[offset + 3] === 0x66 &&
    bytes[offset + 4] === 0x00 &&
    bytes[offset + 5] === 0x00
  );
}

/** `tiff` 指向 TIFF 头（II/MM）。 */
function readOrientation(bytes: Uint8Array, view: DataView, tiff: number): number {
  if (tiff + 8 > bytes.byteLength) return 1;
  const order = bytes[tiff] === 0x49 ? "little" : bytes[tiff] === 0x4d ? "big" : undefined;
  if (!order) return 1;
  const little = order === "little";
  if (view.getUint16(tiff + 2, little) !== 42) return 1;
  const ifdOffset = view.getUint32(tiff + 4, little);
  const ifd = tiff + ifdOffset;
  if (ifd + 2 > bytes.byteLength) return 1;
  const entries = view.getUint16(ifd, little);
  for (let index = 0; index < entries; index += 1) {
    const entry = ifd + 2 + index * 12;
    if (entry + 12 > bytes.byteLength) return 1;
    if (view.getUint16(entry, little) !== 0x0112) continue;
    if (view.getUint16(entry + 2, little) !== 3) return 1; // SHORT
    const value = view.getUint16(entry + 8, little);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}
