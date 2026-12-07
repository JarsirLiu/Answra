/**
 * 模型图片渲染管线：解码 → 按 EXIF 摆正 → 可选几何处理 → 缩到最长边 → 预算内编码。
 *
 * read 图片分支与对话图片入口共用这一条路径，区别只在 `transform` 回调（例如 region 裁切）；
 * 任何调用方都不应再自己拼 decode/orient/resize/encode。
 *
 * 消费式：内部图片在返回前全部释放，返回值只含字节与尺寸，调用方可安全持有。
 */
import { encodeWithinBudget } from "./encode";
import { jpegOrientation } from "./exif";
import type { ImageMediaType } from "./mediaType";
import type { ImageFormat } from "./probe";
import {
  applyOrientation,
  decodeImage,
  freeImage,
  type ImageSize,
  imageSize,
  type PhotonImageHandle,
  resizeToFit,
} from "./transform";

export interface RenderImageOptions {
  /** 已通过源校验的格式，决定是否需要解析 EXIF 方向。 */
  readonly format: ImageFormat;
  readonly preferPng: boolean;
  readonly maxEdge: number;
  /**
   * 摆正方向之后、缩放之前的额外几何处理（如 region 裁切）。
   * 入参图片已摆正；返回值必须把所有权交回管线，未改变尺寸时原样返回即可。
   */
  readonly transform?: (
    image: PhotonImageHandle,
    oriented: ImageSize,
  ) => Promise<PhotonImageHandle>;
}

export interface RenderedImage {
  readonly mediaType: ImageMediaType;
  readonly bytes: Uint8Array;
  /** 摆正方向后、`transform` 之前的尺寸；需要报告坐标基准时用它。 */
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
    working = await applyOrientation(working, imageOrientationOf(options.format, bytes));
    const oriented = imageSize(working);
    if (options.transform !== undefined) working = await options.transform(working, oriented);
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
