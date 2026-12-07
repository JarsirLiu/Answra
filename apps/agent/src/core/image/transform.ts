/**
 * photon 之上的图像原语。不认识对话、read 或任何业务规则，只做像素搬运。
 *
 * 所有权约定（消费式）：`resizeToFit`、`applyOrientation` 成功时释放入参，
 * 返回的新图由调用方负责在最后 `free()`；同一实例不会被重复释放。
 * `encode*` 返回的字节是 JS 副本，释放图片后仍可安全使用。
 */
import { loadPhoton, type PhotonImageHandle } from "./photon";

export type { PhotonImageHandle } from "./photon";

export interface ImageSize {
  width: number;
  height: number;
}

/** EXIF orientation 1–8；1 表示无需变换。 */
export type Orientation = number;

export async function decodeImage(bytes: Uint8Array): Promise<PhotonImageHandle> {
  const photon = await loadPhoton();
  return photon.PhotonImage.new_from_byteslice(bytes);
}

export function imageSize(image: PhotonImageHandle): ImageSize {
  return { width: image.get_width(), height: image.get_height() };
}

/** 等比缩到最长边不超过 `maxEdge`；已达标时原样返回，不复制。 */
export async function resizeToFit(
  image: PhotonImageHandle,
  maxEdge: number,
): Promise<PhotonImageHandle> {
  const { width, height } = imageSize(image);
  if (Math.max(width, height) <= maxEdge) return image;
  return resizeLongestEdge(image, maxEdge);
}

/** 等比缩放到指定最长边（可放大）；已等于目标时原样返回，不复制。 */
export async function resizeLongestEdge(
  image: PhotonImageHandle,
  edge: number,
): Promise<PhotonImageHandle> {
  const { width, height } = imageSize(image);
  const longest = Math.max(width, height);
  if (longest === edge) return image;
  const scale = edge / longest;
  const nextWidth = Math.max(1, Math.round(width * scale));
  const nextHeight = Math.max(1, Math.round(height * scale));
  const photon = await loadPhoton();
  const next = photon.resize(image, nextWidth, nextHeight, photon.SamplingFilter.Lanczos3);
  image.free();
  return next;
}

export interface ImageRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 按左上角与宽高裁切；坐标由调用方保证在图片范围内。 */
export async function cropImage(
  image: PhotonImageHandle,
  rect: ImageRect,
): Promise<PhotonImageHandle> {
  const photon = await loadPhoton();
  const next = photon.crop(image, rect.x, rect.y, rect.x + rect.width, rect.y + rect.height);
  image.free();
  return next;
}

/**
 * 按 EXIF orientation 重排像素。90° 倍数只做索引重映射，不插值，文字不会糊。
 * 1 与非法值原样返回。
 *
 * 峰值约定：先算出目标像素再释放原图，避免 Rust 缓冲、源像素副本与目标图三份
 * 全尺寸缓冲同时存活；源像素副本本身无法提前归还，大图峰值仍以它为主。
 */
export async function applyOrientation(
  image: PhotonImageHandle,
  orientation: Orientation,
): Promise<PhotonImageHandle> {
  if (!Number.isInteger(orientation) || orientation < 2 || orientation > 8) return image;
  const { width, height } = imageSize(image);
  const swap = orientation >= 5;
  const outWidth = swap ? height : width;
  const outHeight = swap ? width : height;
  const target = remapPixels(
    image.get_raw_pixels(),
    orientation,
    width,
    height,
    outWidth,
    outHeight,
  );
  image.free();
  const photon = await loadPhoton();
  return new photon.PhotonImage(target, outWidth, outHeight);
}

/** 按 orientation 把 RGBA 像素重排到新缓冲；`source` 用完即丢弃，不再被持有。 */
function remapPixels(
  source: Uint8Array,
  orientation: Orientation,
  width: number,
  height: number,
  outWidth: number,
  outHeight: number,
): Uint8Array {
  const target = new Uint8Array(outWidth * outHeight * 4);
  for (let y = 0; y < outHeight; y += 1) {
    for (let x = 0; x < outWidth; x += 1) {
      const [sx, sy] = sourcePixel(orientation, x, y, width, height);
      const from = (sy * width + sx) * 4;
      target.set(source.subarray(from, from + 4), (y * outWidth + x) * 4);
    }
  }
  return target;
}

/** 目标坐标 → 源坐标，按 EXIF orientation 定义。 */
function sourcePixel(
  orientation: Orientation,
  x: number,
  y: number,
  width: number,
  height: number,
): [number, number] {
  switch (orientation) {
    case 2:
      return [width - 1 - x, y];
    case 3:
      return [width - 1 - x, height - 1 - y];
    case 4:
      return [x, height - 1 - y];
    case 5:
      return [y, x];
    case 6:
      return [y, height - 1 - x];
    case 7:
      return [width - 1 - y, height - 1 - x];
    case 8:
      return [width - 1 - y, x];
    default:
      return [x, y];
  }
}

/** 摆正后的尺寸：orientation 5–8 交换宽高，非法值按 1 处理。 */
export function orientedImageSize(size: ImageSize, orientation: Orientation): ImageSize {
  const swap = Number.isInteger(orientation) && orientation >= 5 && orientation <= 8;
  return swap
    ? { width: size.height, height: size.width }
    : { width: size.width, height: size.height };
}

/**
 * 把显示方向坐标里的矩形映射回存储坐标，让裁切可以发生在摆正之前。
 *
 * 90° 倍数与镜像都保持轴对齐，因此只映射四角再取包围盒即可；结果钳在存储边界内。
 */
export function mapOrientedRect(
  rect: ImageRect,
  orientation: Orientation,
  stored: ImageSize,
): ImageRect {
  const right = rect.x + rect.width - 1;
  const bottom = rect.y + rect.height - 1;
  const corners = [
    sourcePixel(orientation, rect.x, rect.y, stored.width, stored.height),
    sourcePixel(orientation, right, rect.y, stored.width, stored.height),
    sourcePixel(orientation, rect.x, bottom, stored.width, stored.height),
    sourcePixel(orientation, right, bottom, stored.width, stored.height),
  ];
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const x = Math.max(0, Math.min(...xs));
  const y = Math.max(0, Math.min(...ys));
  const maxX = Math.min(stored.width - 1, Math.max(...xs));
  const maxY = Math.min(stored.height - 1, Math.max(...ys));
  return { x, y, width: maxX - x + 1, height: maxY - y + 1 };
}

/** 编码为 PNG（无损，适合文字与透明）。返回值是副本。 */
export function encodePng(image: PhotonImageHandle): Uint8Array {
  return new Uint8Array(image.get_bytes());
}

/** 编码为 JPEG，`quality` 取 1–100。返回值是副本。 */
export function encodeJpeg(image: PhotonImageHandle, quality: number): Uint8Array {
  return new Uint8Array(image.get_bytes_jpeg(quality));
}

export function freeImage(image: PhotonImageHandle): void {
  image.free();
}
