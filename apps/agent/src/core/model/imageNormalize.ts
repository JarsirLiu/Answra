/**
 * 对话图片入口归一化：达标透传，超限按比例缩小并重编码。
 *
 * 只改 `images[].dataUrl` 的内容，不改请求/持久化形状；调用方必须在创建用户消息、
 * 写 `session_items` 之前完成这一步，让落库、快照与每轮模型请求拿到同一份字节。
 */
import type { ConversationImage } from "@answra/shared";
import { jpegOrientation } from "../image/exif";
import {
  IMAGE_MESSAGE_MAX_BYTES,
  IMAGE_OUTPUT_MAX_BYTES,
  IMAGE_OUTPUT_MAX_EDGE,
  IMAGE_SOURCE_MAX_BYTES,
  IMAGE_SOURCE_MAX_PIXELS,
  JPEG_QUALITY_LADDER,
  OUTPUT_SHRINK_ROUNDS,
  OUTPUT_SHRINK_STEP,
  PNG_PREFERRED_MAX_PIXELS,
} from "../image/limits";
import { probeImage } from "../image/probe";
import {
  applyOrientation,
  decodeImage,
  encodeJpeg,
  encodePng,
  freeImage,
  imageSize,
  resizeToFit,
} from "../image/transform";
import { parseDataUrl } from "./imageInput";

const UNSUPPORTED_MESSAGE = "图片格式仅支持 PNG、JPEG、WebP 或 GIF";

interface NormalizedImage {
  image: ConversationImage;
  bytes: number;
}

/** 逐张归一化，并累计单条消息总预算；任一张失败即整体失败，不静默丢弃。 */
export async function normalizeImages(
  images: readonly ConversationImage[],
): Promise<ConversationImage[]> {
  const normalized: ConversationImage[] = [];
  let totalBytes = 0;
  for (const image of images) {
    const prepared = await normalizeImage(image);
    totalBytes += prepared.bytes;
    if (totalBytes > IMAGE_MESSAGE_MAX_BYTES)
      throw new Error(`单条消息的图片总量不能超过 ${formatBytes(IMAGE_MESSAGE_MAX_BYTES)}`);
    normalized.push(prepared.image);
  }
  return normalized;
}

async function normalizeImage(image: ConversationImage): Promise<NormalizedImage> {
  const { bytes } = parseDataUrl(image.dataUrl, IMAGE_SOURCE_MAX_BYTES);
  const probe = probeImage(bytes);
  if (!probe) throw new Error(UNSUPPORTED_MESSAGE);
  if (probe.width * probe.height > IMAGE_SOURCE_MAX_PIXELS)
    throw new Error(`图片超过 ${formatPixels(IMAGE_SOURCE_MAX_PIXELS)}像素，请先裁剪后再发送`);

  // 动图不重编码：压成静态首帧会丢掉用户真正想看的内容。
  if (probe.animated) {
    if (bytes.byteLength > IMAGE_OUTPUT_MAX_BYTES)
      throw new Error(`动图不能超过 ${formatBytes(IMAGE_OUTPUT_MAX_BYTES)}，请压缩后再发送`);
    return { image, bytes: bytes.byteLength };
  }

  const longestEdge = Math.max(probe.width, probe.height);
  if (longestEdge <= IMAGE_OUTPUT_MAX_EDGE && bytes.byteLength <= IMAGE_OUTPUT_MAX_BYTES)
    return { image, bytes: bytes.byteLength };

  return shrinkAndEncode(image.name, bytes, probe);
}

/** 解码 → 摆正方向 → 缩到最长边上限 → PNG/JPEG 阶梯压到字节预算内。 */
async function shrinkAndEncode(
  name: string,
  bytes: Uint8Array,
  probe: { format: string; hasAlpha: boolean; width: number; height: number },
): Promise<NormalizedImage> {
  const orientation = probe.format === "jpeg" ? jpegOrientation(bytes) : 1;
  let working = await decodeImage(bytes);
  working = await applyOrientation(working, orientation);
  working = await resizeToFit(working, IMAGE_OUTPUT_MAX_EDGE);
  try {
    const preferPng =
      probe.hasAlpha ||
      probe.format === "png" ||
      probe.width * probe.height <= PNG_PREFERRED_MAX_PIXELS;
    for (let round = 0; ; round += 1) {
      if (preferPng) {
        const png = encodePng(working);
        if (png.byteLength <= IMAGE_OUTPUT_MAX_BYTES)
          return { image: toImage(name, "image/png", png), bytes: png.byteLength };
      }
      for (const quality of JPEG_QUALITY_LADDER) {
        const jpeg = encodeJpeg(working, quality);
        if (jpeg.byteLength <= IMAGE_OUTPUT_MAX_BYTES)
          return { image: toImage(name, "image/jpeg", jpeg), bytes: jpeg.byteLength };
      }
      if (round >= OUTPUT_SHRINK_ROUNDS) break;
      const { width, height } = imageSize(working);
      const nextEdge = Math.max(1, Math.floor(Math.max(width, height) * OUTPUT_SHRINK_STEP));
      working = await resizeToFit(working, nextEdge);
    }
  } finally {
    freeImage(working);
  }
  throw new Error(`图片压缩后仍超过 ${formatBytes(IMAGE_OUTPUT_MAX_BYTES)}，请裁剪后再发送`);
}

function toImage(name: string, mediaType: string, bytes: Uint8Array): ConversationImage {
  return { name, dataUrl: `data:${mediaType};base64,${Buffer.from(bytes).toString("base64")}` };
}

function formatBytes(bytes: number): string {
  const megabytes = bytes / 1024 / 1024;
  return `${Number.isInteger(megabytes) ? megabytes : megabytes.toFixed(2)} MB`;
}

function formatPixels(pixels: number): string {
  return `${Math.round(pixels / 1_000_000)} 兆`;
}
