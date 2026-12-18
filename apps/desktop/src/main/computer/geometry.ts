/** 平台无关的显示器/坐标几何纯函数：不依赖 Electron、Win32 或共享 DTO 之外的状态。 */
import type { ComputerObservationRegion, ComputerScreenBounds } from "@answra/shared/schema";
import type { PhysicalPoint, PlatformCaptureRegion } from "./ports/computerPlatformAdapter";

/** 把最新截图中的像素坐标映射到目标显示器的物理像素。 */
export function screenshotPointToPhysical(
  point: { readonly x: number; readonly y: number },
  screenshot: { readonly width: number; readonly height: number },
  bounds: ComputerScreenBounds,
): PhysicalPoint {
  const width = Math.max(1, Math.floor(screenshot.width));
  const height = Math.max(1, Math.floor(screenshot.height));
  const x = Math.min(width - 1, Math.max(0, Math.round(point.x)));
  const y = Math.min(height - 1, Math.max(0, Math.round(point.y)));
  return {
    x:
      bounds.x +
      Math.min(bounds.width - 1, Math.round((x / Math.max(1, width - 1)) * (bounds.width - 1))),
    y:
      bounds.y +
      Math.min(bounds.height - 1, Math.round((y / Math.max(1, height - 1)) * (bounds.height - 1))),
  };
}

/**
 * 把显示器归一化区域（0~1000，x+width/y+height 不超出 1000）换算成相对显示器左上角的
 * 物理像素裁剪矩形；至少 1x1 且不超出 bounds。
 */
export function normalizedRegionToDisplayPixels(
  region: ComputerObservationRegion,
  bounds: ComputerScreenBounds,
): PlatformCaptureRegion {
  const width = Math.max(1, Math.floor(bounds.width));
  const height = Math.max(1, Math.floor(bounds.height));
  const left = mapRegionEdge(region.x, width);
  const top = mapRegionEdge(region.y, height);
  const right = Math.min(width, Math.max(left + 1, mapRegionEdge(region.x + region.width, width)));
  const bottom = Math.min(
    height,
    Math.max(top + 1, mapRegionEdge(region.y + region.height, height)),
  );
  return {
    x: Math.min(left, width - 1),
    y: Math.min(top, height - 1),
    width: Math.max(1, right - Math.min(left, width - 1)),
    height: Math.max(1, bottom - Math.min(top, height - 1)),
  };
}

function mapRegionEdge(value: number, extent: number): number {
  const clamped = Math.min(1000, Math.max(0, value));
  return Math.min(extent, Math.round((clamped / 1000) * extent));
}

/** 在长边不超过 maxEdge 的前提下等比缩放，最小 1x1。 */
export function fitWithinMaxEdge(
  width: number,
  height: number,
  maxEdge: number,
): { readonly width: number; readonly height: number } {
  const safeWidth = Math.max(1, Math.floor(width));
  const safeHeight = Math.max(1, Math.floor(height));
  const safeMaxEdge = Math.max(1, Math.floor(maxEdge));
  const longEdge = Math.max(safeWidth, safeHeight);
  if (longEdge <= safeMaxEdge) return { width: safeWidth, height: safeHeight };
  const ratio = safeMaxEdge / longEdge;
  return {
    width: Math.max(1, Math.round(safeWidth * ratio)),
    height: Math.max(1, Math.round(safeHeight * ratio)),
  };
}
