/**
 * Windows 屏幕枚举与捕获原语：基于 Electron screen / desktopCapturer / nativeImage。
 * 输出统一使用虚拟桌面中的物理像素边界；截图按长边上限等比缩放并编码为 JPEG。
 * 保留 Answra 自身窗口在观察截图中，使截图与真实输入焦点一致。
 */
import type { ComputerWindowBounds } from "@answra/shared/schema";
import { desktopCapturer, type NativeImage, nativeImage, screen } from "electron";
import { fitWithinMaxEdge } from "../../geometry";
import {
  ComputerPlatformError,
  type PlatformCapture,
  type PlatformCaptureOptions,
  type PlatformCaptureRegion,
  type PlatformDisplay,
} from "../../ports/computerPlatformAdapter";

const MAX_CAPTURE_ATTEMPTS = 3;
const CAPTURE_RETRY_BASE_MS = 120;
/** Own-window exclusion takes effect on a DWM composition frame; wait briefly before capturing. */

/** 纯函数：把 Electron 显示器的 DIP 边界换算成物理像素；优先使用系统换算结果。 */
export function physicalBoundsForDisplay(
  dipBounds: ComputerWindowBounds,
  scaleFactor: number,
  converted?: ComputerWindowBounds,
): ComputerWindowBounds {
  if (
    converted !== undefined &&
    Number.isFinite(converted.width) &&
    Number.isFinite(converted.height) &&
    converted.width > 0 &&
    converted.height > 0
  ) {
    return {
      x: Math.trunc(converted.x),
      y: Math.trunc(converted.y),
      width: Math.max(1, Math.trunc(converted.width)),
      height: Math.max(1, Math.trunc(converted.height)),
    };
  }
  const scale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
  return {
    x: Math.round(dipBounds.x * scale),
    y: Math.round(dipBounds.y * scale),
    width: Math.max(1, Math.round(dipBounds.width * scale)),
    height: Math.max(1, Math.round(dipBounds.height * scale)),
  };
}

function displayPhysicalBounds(display: Electron.Display): ComputerWindowBounds {
  const dipBounds = {
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
  };
  let converted: ComputerWindowBounds | undefined;
  try {
    if (typeof screen.dipToScreenRect === "function") {
      const rect = screen.dipToScreenRect(null, display.bounds);
      converted = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }
  } catch {
    converted = undefined;
  }
  return physicalBoundsForDisplay(dipBounds, display.scaleFactor, converted);
}

export function listPlatformDisplays(): readonly PlatformDisplay[] {
  let displays: Electron.Display[];
  try {
    displays = screen.getAllDisplays();
  } catch (error) {
    throw new ComputerPlatformError(
      "capture-failed",
      `读取显示器信息失败：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  let primaryId: number | undefined;
  try {
    primaryId = screen.getPrimaryDisplay().id;
  } catch {
    primaryId = displays[0]?.id;
  }
  return displays.map((display) => ({
    nativeId: String(display.id),
    isPrimary: display.id === primaryId,
    bounds: displayPhysicalBounds(display),
    scaleFactor:
      Number.isFinite(display.scaleFactor) && display.scaleFactor > 0 ? display.scaleFactor : 1,
  }));
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new ComputerPlatformError("cancelled", "桌面命令已取消"));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new ComputerPlatformError("cancelled", "桌面命令已取消"));
    };
    const timer = setTimeout(
      () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      },
      Math.max(0, ms),
    );
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new ComputerPlatformError("cancelled", "桌面命令已取消");
  }
}

/** 纯函数：把裁剪矩形钳制到图像像素范围内，至少保留 1x1。 */
export function clampCaptureRegion(
  region: PlatformCaptureRegion,
  imageWidth: number,
  imageHeight: number,
): PlatformCaptureRegion {
  const width = Math.max(1, Math.floor(imageWidth));
  const height = Math.max(1, Math.floor(imageHeight));
  const x = clampInt(region.x, 0, width - 1);
  const y = clampInt(region.y, 0, height - 1);
  const right = clampInt(x + Math.max(1, Math.trunc(region.width)), x + 1, width);
  const bottom = clampInt(y + Math.max(1, Math.trunc(region.height)), y + 1, height);
  return { x, y, width: right - x, height: bottom - y };
}

/**
 * 将按显示器物理尺寸计算的裁剪矩形换算到 desktopCapturer 实际返回的 thumbnail 尺寸。
 * Electron 可能返回低于请求尺寸的 thumbnail，因此不能直接把显示器像素坐标交给 NativeImage.crop。
 */
export function scaleCaptureRegionToImage(
  region: PlatformCaptureRegion,
  displayWidth: number,
  displayHeight: number,
  imageWidth: number,
  imageHeight: number,
): PlatformCaptureRegion {
  const sourceWidth = Math.max(1, Math.floor(displayWidth));
  const sourceHeight = Math.max(1, Math.floor(displayHeight));
  const targetWidth = Math.max(1, Math.floor(imageWidth));
  const targetHeight = Math.max(1, Math.floor(imageHeight));
  const scaled = {
    x: Math.round((region.x * targetWidth) / sourceWidth),
    y: Math.round((region.y * targetHeight) / sourceHeight),
    width: Math.max(1, Math.round((region.width * targetWidth) / sourceWidth)),
    height: Math.max(1, Math.round((region.height * targetHeight) / sourceHeight)),
  };
  return clampCaptureRegion(scaled, targetWidth, targetHeight);
}

function clampInt(value: number, min: number, max: number): number {
  const integer = Number.isFinite(value) ? Math.trunc(value) : min;
  return Math.min(max, Math.max(min, integer));
}

function encodeJpeg(image: NativeImage, options: PlatformCaptureOptions): PlatformCapture {
  const original = image.getSize();
  const fitted = fitWithinMaxEdge(original.width, original.height, options.maxEdge);
  const resized =
    fitted.width === original.width && fitted.height === original.height
      ? image
      : image.resize({ width: fitted.width, height: fitted.height, quality: "good" });
  const quality = Math.min(100, Math.max(1, Math.round(options.quality)));
  const bytes = resized.toJPEG(quality);
  if (!bytes || bytes.length === 0) {
    throw new ComputerPlatformError("capture-failed", "屏幕截图编码为空");
  }
  return {
    base64: bytes.toString("base64"),
    mediaType: "image/jpeg",
    width: fitted.width,
    height: fitted.height,
  };
}

/**
 * 在截图上叠加与 ComputerAct 相同的 0~1000 坐标网格。
 * 网格只用于视觉定位，输入坐标仍由 computerService 按显示器物理边界换算。
 */
function addCoordinateGrid(
  image: NativeImage,
  displayWidth: number,
  displayHeight: number,
  region: PlatformCaptureRegion | undefined,
): NativeImage {
  const size = image.getSize();
  if (size.width < 2 || size.height < 2) return image;
  const source = region ?? { x: 0, y: 0, width: displayWidth, height: displayHeight };
  const bitmap = Buffer.from(image.toBitmap());
  const lineColor = { blue: 220, green: 190, red: 60, alpha: 112 };
  const blend = (offset: number): void => {
    const background = bitmap[offset + 3] ?? 255;
    const blue = bitmap[offset] ?? 0;
    const green = bitmap[offset + 1] ?? 0;
    const red = bitmap[offset + 2] ?? 0;
    const alpha = lineColor.alpha + ((255 - lineColor.alpha) * (255 - background)) / 255;
    bitmap[offset] = Math.round(
      (lineColor.blue * lineColor.alpha + blue * (255 - lineColor.alpha)) / 255,
    );
    bitmap[offset + 1] = Math.round(
      (lineColor.green * lineColor.alpha + green * (255 - lineColor.alpha)) / 255,
    );
    bitmap[offset + 2] = Math.round(
      (lineColor.red * lineColor.alpha + red * (255 - lineColor.alpha)) / 255,
    );
    bitmap[offset + 3] = Math.round(alpha);
  };
  const drawVertical = (x: number): void => {
    if (x < 0 || x >= size.width) return;
    for (let y = 0; y < size.height; y += 1) blend((y * size.width + x) * 4);
  };
  const drawHorizontal = (y: number): void => {
    if (y < 0 || y >= size.height) return;
    for (let x = 0; x < size.width; x += 1) blend((y * size.width + x) * 4);
  };
  for (let mark = 0; mark <= 1000; mark += 100) {
    const displayX = (mark * displayWidth) / 1000;
    const displayY = (mark * displayHeight) / 1000;
    drawVertical(Math.round(((displayX - source.x) * size.width) / source.width));
    drawHorizontal(Math.round(((displayY - source.y) * size.height) / source.height));
  }
  return nativeImage.createFromBitmap(bitmap, { width: size.width, height: size.height });
}

export async function captureDisplay(
  display: PlatformDisplay,
  options: PlatformCaptureOptions,
): Promise<PlatformCapture> {
  assertNotAborted(options.signal);
  {
    const thumbnailSize = {
      width: Math.max(1, Math.round(display.bounds.width)),
      height: Math.max(1, Math.round(display.bounds.height)),
    };
    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_CAPTURE_ATTEMPTS; attempt += 1) {
      assertNotAborted(options.signal);
      try {
        const sources = await desktopCapturer.getSources({
          thumbnailSize,
          types: ["screen"],
        });
        assertNotAborted(options.signal);
        const matched =
          sources.find((source) => String(source.display_id ?? "") === display.nativeId) ??
          (sources.length === 1 ? sources[0] : undefined);
        let image = matched?.thumbnail;
        if (image && !image.isEmpty()) {
          assertNotAborted(options.signal);
          if (options.region !== undefined) {
            const size = image.getSize();
            image = image.crop(
              scaleCaptureRegionToImage(
                options.region,
                display.bounds.width,
                display.bounds.height,
                size.width,
                size.height,
              ),
            );
          }
          image = addCoordinateGrid(
            image,
            display.bounds.width,
            display.bounds.height,
            options.region,
          );
          return encodeJpeg(image, options);
        }
        lastError = new ComputerPlatformError("capture-failed", "没有可用的屏幕画面");
      } catch (error) {
        if (error instanceof ComputerPlatformError && error.code === "cancelled") throw error;
        lastError = error;
        if (error instanceof ComputerPlatformError && error.code === "capture-failed") {
          // 编码/匹配失败也按可重试处理一次，仍无法得到帧则向上抛出。
          lastError = error;
        }
      }
      if (attempt < MAX_CAPTURE_ATTEMPTS) {
        await abortableDelay(CAPTURE_RETRY_BASE_MS * attempt, options.signal);
      }
    }
    if (lastError instanceof ComputerPlatformError) throw lastError;
    throw new ComputerPlatformError(
      "capture-failed",
      `屏幕捕获失败：${lastError instanceof Error ? lastError.message : String(lastError ?? "")}`,
    );
  }
}
