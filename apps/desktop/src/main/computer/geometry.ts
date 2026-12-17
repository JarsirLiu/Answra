/** 平台无关的显示器/坐标几何纯函数：不依赖 Electron、Win32 或共享 DTO 之外的状态。 */
import type { ComputerObservationRegion, ComputerWindowBounds } from "@answra/shared/schema";
import type {
  PhysicalPoint,
  PlatformCaptureRegion,
  PlatformDisplay,
} from "./ports/computerPlatformAdapter";

/** 把归一化 0~1000 坐标映射到目标显示器的物理像素（0 对应首像素，1000 对应末像素）。 */
export function normalizedPointToPhysical(
  point: { readonly x: number; readonly y: number },
  bounds: ComputerWindowBounds,
): PhysicalPoint {
  return {
    x: bounds.x + mapAxis(point.x, bounds.width),
    y: bounds.y + mapAxis(point.y, bounds.height),
  };
}

function mapAxis(value: number, extent: number): number {
  const normalized = Math.min(1000, Math.max(0, value));
  const lastPixel = Math.max(0, extent - 1);
  return Math.min(lastPixel, Math.round((normalized / 1000) * lastPixel));
}

/**
 * 把显示器归一化区域（0~1000，x+width/y+height 不超出 1000）换算成相对显示器左上角的
 * 物理像素裁剪矩形；至少 1x1 且不超出 bounds。
 */
export function normalizedRegionToDisplayPixels(
  region: ComputerObservationRegion,
  bounds: ComputerWindowBounds,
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

/** 选择与给定窗口边界交集面积最大的显示器；没有交集时选中心距离最近的；再不行取主屏。 */
export function selectDisplayForBounds(
  displays: readonly PlatformDisplay[],
  bounds: ComputerWindowBounds | null,
): PlatformDisplay | undefined {
  if (displays.length === 0) return undefined;
  if (bounds === null) {
    return displays.find((display) => display.isPrimary) ?? displays[0];
  }
  let best: PlatformDisplay | undefined;
  let bestArea = 0;
  for (const display of displays) {
    const area = intersectionArea(display.bounds, bounds);
    if (area > bestArea) {
      bestArea = area;
      best = display;
    }
  }
  if (best !== undefined) return best;

  const windowCenter = centerOf(bounds);
  let nearest = displays[0];
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const display of displays) {
    const displayCenter = centerOf(display.bounds);
    const distance = squaredDistance(windowCenter, displayCenter);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = display;
    }
  }
  return nearest;
}

function intersectionArea(a: ComputerWindowBounds, b: ComputerWindowBounds): number {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= left || bottom <= top) return 0;
  return (right - left) * (bottom - top);
}

function centerOf(bounds: ComputerWindowBounds): { x: number; y: number } {
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
}

function squaredDistance(
  a: { readonly x: number; readonly y: number },
  b: { readonly x: number; readonly y: number },
): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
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
