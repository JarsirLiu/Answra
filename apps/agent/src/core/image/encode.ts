/**
 * 把解码后的图片压进单张预算：PNG 优先（文字、透明），超出时走 JPEG 质量阶梯，
 * 单档仍超字节预算则继续缩小，直到落进预算或耗尽轮次。
 *
 * 消费式：无论成功失败都会释放传入的图片；返回的字节是 JS 副本。
 */
import { formatBytes } from "./format";
import {
  IMAGE_OUTPUT_MAX_BYTES,
  JPEG_QUALITY_LADDER,
  OUTPUT_SHRINK_ROUNDS,
  OUTPUT_SHRINK_STEP,
} from "./limits";
import {
  encodeJpeg,
  encodePng,
  freeImage,
  imageSize,
  type PhotonImageHandle,
  resizeToFit,
} from "./transform";

export interface EncodedImage {
  readonly mediaType: "image/png" | "image/jpeg";
  readonly bytes: Uint8Array;
  /** 实际编码尺寸：预算收缩后的结果，必须以此回报给模型而不是编码前的尺寸。 */
  readonly width: number;
  readonly height: number;
}

export async function encodeWithinBudget(
  image: PhotonImageHandle,
  options: { preferPng: boolean },
): Promise<EncodedImage> {
  let working = image;
  try {
    for (let round = 0; ; round += 1) {
      if (options.preferPng) {
        const png = encodePng(working);
        if (png.byteLength <= IMAGE_OUTPUT_MAX_BYTES)
          return { mediaType: "image/png", bytes: png, ...imageSize(working) };
      }
      for (const quality of JPEG_QUALITY_LADDER) {
        const jpeg = encodeJpeg(working, quality);
        if (jpeg.byteLength <= IMAGE_OUTPUT_MAX_BYTES)
          return { mediaType: "image/jpeg", bytes: jpeg, ...imageSize(working) };
      }
      if (round >= OUTPUT_SHRINK_ROUNDS) break;
      const { width, height } = imageSize(working);
      const nextEdge = Math.max(1, Math.floor(Math.max(width, height) * OUTPUT_SHRINK_STEP));
      working = await resizeToFit(working, nextEdge);
    }
  } finally {
    freeImage(working);
  }
  throw new Error(`图片压缩后仍超过 ${formatBytes(IMAGE_OUTPUT_MAX_BYTES)}，请裁剪后再读取或发送`);
}
