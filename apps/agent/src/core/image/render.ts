/**
 * 模型图片渲染管线：解码 →（可选裁切）→ 按 EXIF 摆正 → 缩放 → 预算内编码。
 *
 * read 图片分支与对话图片入口共用这一条路径，裁切只是可选参数；调用方不得自己拼
 * decode/orient/resize/encode。
 *
 * 峰值约定：裁切与缩放都在摆正之前或在小图上执行，`applyOrientation` 只处理
 * 裁切结果或已缩到 `maxEdge` 的图，避免 50MP 原图整幅重排。
 *
 * 消费式：内部图片在返回前全部释放，返回值只含字节与尺寸，调用方可安全持有。
 */
import { encodeWithinBudget } from "./encode";
import { jpegOrientation } from "./exif";
import type { ImageMediaType } from "./mediaType";
import type { ImageFormat } from "./probe";
import {
  applyOrientation,
  cropImage,
  decodeImage,
  freeImage,
  type ImageRect,
  imageSize,
  mapOrientedRect,
  orientedImageSize,
  type PhotonImageHandle,
  resizeLongestEdge,
  resizeToFit,
} from "./transform";

export interface RenderImageOptions {
  /** 已通过源校验的格式，决定是否需要解析 EXIF 方向。 */
  readonly format: ImageFormat;
  readonly preferPng: boolean;
  readonly maxEdge: number;
  /**
   * 按显示方向坐标裁切，坐标基于摆正后的整图。
   * 实际裁切在存储坐标里先做，再摆正裁切结果，避免整幅像素重排。
   */
  readonly crop?: ImageRect;
  /** 裁切结果最长边小于该值时放大，提高小字可读性；仍受 `maxEdge` 与源图尺寸约束。 */
  readonly upscaleTo?: number;
}

export interface RenderedImage {
  readonly mediaType: ImageMediaType;
  readonly bytes: Uint8Array;
  /** 摆正后的整图尺寸（裁切前）；需要报告坐标基准时用它。 */
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  /** 编码后的实际尺寸，可能因字节预算再次收缩。 */
  readonly width: number;
  readonly height: number;
}

/** EXIF 方向只对 JPEG 有意义；其余格式按 1 处理。 */
export function imageOrientationOf(format: ImageFormat, bytes: Uint8Array): number {
  return format === "jpeg" ? jpegOrientation(bytes) : 1;
}

export async function renderImageForModel(
  bytes: Uint8Array,
  options: RenderImageOptions,
): Promise<RenderedImage> {
  let working: PhotonImageHandle | undefined = await decodeImage(bytes);
  try {
    const stored = imageSize(working);
    const orientation = imageOrientationOf(options.format, bytes);
    const oriented = orientedImageSize(stored, orientation);

    if (options.crop === undefined) {
      // 先缩到目标尺寸再摆正：摆正只处理小图，整幅原图不参与重排。
      working = await resizeToFit(working, options.maxEdge);
      working = await applyOrientation(working, orientation);
    } else {
      const crop = options.crop;
      working = await cropImage(working, mapOrientedRect(crop, orientation, stored));
      working = await applyOrientation(working, orientation);
      const upscaleTo = Math.min(
        options.upscaleTo ?? 0,
        options.maxEdge,
        Math.max(oriented.width, oriented.height),
      );
      if (upscaleTo > 0 && Math.max(crop.width, crop.height) < upscaleTo)
        working = await resizeLongestEdge(working, upscaleTo);
    }
    working = await resizeToFit(working, options.maxEdge);

    const owned = working;
    // encodeWithinBudget 接管并释放图片，先清空本地引用避免 finally 重复释放。
    working = undefined;
    const encoded = await encodeWithinBudget(owned, { preferPng: options.preferPng });
    return {
      mediaType: encoded.mediaType,
      bytes: encoded.bytes,
      sourceWidth: oriented.width,
      sourceHeight: oriented.height,
      width: encoded.width,
      height: encoded.height,
    };
  } finally {
    if (working !== undefined) freeImage(working);
  }
}
