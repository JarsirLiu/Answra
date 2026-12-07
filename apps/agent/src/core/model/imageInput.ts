/** 把外部图片 data URL 校验并解码成 AI SDK 可用的媒体类型与字节。 */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

/**
 * `maxBytes` 缺省是最终送模上限（8MB）。入口归一化可以先用更大的源上限解码原图，
 * 但归一化结束后必须再按缺省上限校验一次。
 */
export function parseDataUrl(
  value: string,
  maxBytes: number = MAX_IMAGE_BYTES,
): { mediaType: string; bytes: Uint8Array } {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match?.[1] || !match[2] || !ALLOWED_IMAGE_TYPES.has(match[1].toLowerCase()))
    throw new Error("图片格式仅支持 PNG、JPEG、WebP 或 GIF");
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes)
    throw new Error(`单张图片不能超过 ${formatMegabytes(maxBytes)}`);
  return { mediaType: match[1].toLowerCase(), bytes: new Uint8Array(bytes) };
}

function formatMegabytes(bytes: number): string {
  const megabytes = bytes / 1024 / 1024;
  return `${Number.isInteger(megabytes) ? megabytes : megabytes.toFixed(1)} MB`;
}
