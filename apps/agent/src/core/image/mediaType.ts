/**
 * 图片媒体类型的唯一映射：probe 格式 ↔ MIME ↔ 展示名。
 *
 * 三张表都用穷尽 `Record` 固定，新增格式时漏写任意一张都会编译失败；
 * 调用方不得再各自维护 `switch` 或字符串字面量。
 */
import type { ImageFormat } from "./probe";

export const IMAGE_MEDIA_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

export type ImageMediaType = (typeof IMAGE_MEDIA_TYPES)[number];

const MEDIA_TYPE_BY_FORMAT: Record<ImageFormat, ImageMediaType> = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

const LABEL_BY_MEDIA_TYPE: Record<ImageMediaType, string> = {
  "image/png": "PNG",
  "image/jpeg": "JPEG",
  "image/webp": "WebP",
  "image/gif": "GIF",
};

export function imageMediaTypeOf(format: ImageFormat): ImageMediaType {
  return MEDIA_TYPE_BY_FORMAT[format];
}

/** 面向用户的格式名，如 JPEG / WebP。 */
export function imageMediaTypeLabel(mediaType: ImageMediaType): string {
  return LABEL_BY_MEDIA_TYPE[mediaType];
}

export function isImageMediaType(value: string): value is ImageMediaType {
  return (IMAGE_MEDIA_TYPES as readonly string[]).includes(value);
}
