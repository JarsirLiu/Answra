/**
 * `read` 工具的图片分支：探测文件头 → 上限校验 → 整图透传或交给共享渲染管线。
 *
 * 只返回字节与元数据，不写文件、不记录会话；字节是否进入模型请求由调用方交给
 * `core/attachment/pendingImages` 决定。解码/摆正/裁切/编码一律走 `core/image/render`。
 */
import { formatBytes, formatPixels } from "../../../../image/format";
import {
  IMAGE_OUTPUT_MAX_BYTES,
  IMAGE_OUTPUT_MAX_EDGE,
  IMAGE_SOURCE_MAX_BYTES,
  IMAGE_SOURCE_MAX_PIXELS,
  PNG_PREFERRED_MAX_PIXELS,
} from "../../../../image/limits";
import { type ImageMediaType, imageMediaTypeOf } from "../../../../image/mediaType";
import { probeImage } from "../../../../image/probe";
import { imageOrientationOf, renderImageForModel } from "../../../../image/render";
import { cropImage, resizeLongestEdge } from "../../../../image/transform";
import { type ImageRegion, resolveImageRegion } from "./region";

/** 区域裁剪后的目标最长边：小字放大后再交给模型。 */
export const REGION_TARGET_MIN_EDGE = 1024;

/** 用户输入合法但当前不能处理（格式、越界、动图等），由工具映射为 invalid-input。 */
export class ReadImageInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReadImageInputError";
  }
}

export interface ReadImageRequest {
  readonly bytes: Uint8Array;
  readonly region?: readonly number[];
  readonly pad?: number;
}

export interface ReadImageResult {
  readonly mediaType: ImageMediaType;
  readonly bytes: Uint8Array;
  /** 方向修正后的源图尺寸；区域坐标与 `region` 都基于这组尺寸。 */
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly width: number;
  readonly height: number;
  readonly animated: boolean;
  readonly region?: ImageRegion;
}

export async function processReadImage(input: ReadImageRequest): Promise<ReadImageResult> {
  if (input.bytes.byteLength > IMAGE_SOURCE_MAX_BYTES)
    throw new ReadImageInputError(
      `图片 ${formatBytes(input.bytes.byteLength)}，超过单张读取上限 ${formatBytes(IMAGE_SOURCE_MAX_BYTES)}`,
    );
  const probe = probeImage(input.bytes);
  if (probe === undefined) throw new ReadImageInputError("图片格式仅支持 PNG、JPEG、WebP 或 GIF");
  if (probe.width * probe.height > IMAGE_SOURCE_MAX_PIXELS)
    throw new ReadImageInputError(
      `图片超过 ${formatPixels(IMAGE_SOURCE_MAX_PIXELS)}像素，请先裁剪后再读取`,
    );
  if (input.pad !== undefined && input.region === undefined)
    throw new ReadImageInputError("pad 只能和 region 一起使用");
  if (input.region !== undefined && probe.animated)
    throw new ReadImageInputError("动图不支持 region 区域读取，请先截取静态帧");

  const orientation = imageOrientationOf(probe.format, input.bytes);
  const withinBudget =
    Math.max(probe.width, probe.height) <= IMAGE_OUTPUT_MAX_EDGE &&
    input.bytes.byteLength <= IMAGE_OUTPUT_MAX_BYTES;
  // 带 EXIF 方向的 JPEG 不能透传：provider 对 EXIF 的处理不一致，而 region 坐标基于摆正后的画面。
  // 只有方向为 1 时，原始字节、sourceWidth/sourceHeight 与 region 才在同一个坐标系。
  if (input.region === undefined && withinBudget && orientation === 1) {
    return {
      mediaType: imageMediaTypeOf(probe.format),
      bytes: input.bytes,
      sourceWidth: probe.width,
      sourceHeight: probe.height,
      width: probe.width,
      height: probe.height,
      animated: probe.animated,
    };
  }
  if (probe.animated)
    throw new ReadImageInputError(
      `动图不能超过 ${formatBytes(IMAGE_OUTPUT_MAX_BYTES)}，请截取静态帧后再读取`,
    );

  const requestedRegion = input.region;
  let resolvedRegion: ImageRegion | undefined;
  const rendered = await renderImageForModel(input.bytes, {
    format: probe.format,
    maxEdge: IMAGE_OUTPUT_MAX_EDGE,
    preferPng:
      probe.hasAlpha ||
      probe.format === "png" ||
      probe.width * probe.height <= PNG_PREFERRED_MAX_PIXELS,
    ...(requestedRegion === undefined
      ? {}
      : {
          transform: async (image, oriented) => {
            let region: ImageRegion;
            try {
              region = resolveImageRegion({
                region: requestedRegion,
                pad: input.pad,
                size: oriented,
              });
            } catch (error) {
              throw new ReadImageInputError(error instanceof Error ? error.message : "region 无效");
            }
            resolvedRegion = region;
            let cropped = await cropImage(image, region);
            const targetEdge = Math.min(
              REGION_TARGET_MIN_EDGE,
              Math.max(oriented.width, oriented.height),
            );
            if (Math.max(region.width, region.height) < targetEdge)
              cropped = await resizeLongestEdge(cropped, targetEdge);
            return cropped;
          },
        }),
  });

  return {
    mediaType: rendered.mediaType,
    bytes: rendered.bytes,
    sourceWidth: rendered.sourceWidth,
    sourceHeight: rendered.sourceHeight,
    width: rendered.width,
    height: rendered.height,
    animated: false,
    ...(resolvedRegion === undefined ? {} : { region: resolvedRegion }),
  };
}
