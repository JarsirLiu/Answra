import type { RegionRect, ReplyBarPlacement } from "@answra/shared";

const SELECTION_GAP = 12;

/** Computes a selection-relative position without knowing anything about Electron windows. */
export function positionWindowNearSelection(
  rect: RegionRect,
  displayBounds: { x: number; y: number },
  workArea: { x: number; y: number; width: number; height: number },
  windowSize: { width: number; height: number },
): { x: number; y: number } {
  const x = Math.round(rect.x + displayBounds.x + (rect.width - windowSize.width) / 2);
  const y = Math.round(rect.y + displayBounds.y + rect.height + SELECTION_GAP);
  return {
    x: Math.min(Math.max(x, workArea.x), workArea.x + workArea.width - windowSize.width),
    y: Math.min(Math.max(y, workArea.y), workArea.y + workArea.height - windowSize.height),
  };
}

/** Places the reply bar below the pointer that completed the selection. */
export function positionWindowNearPoint(
  point: { x: number; y: number },
  displayBounds: { x: number; y: number },
  workArea: { x: number; y: number; width: number; height: number },
  windowSize: { width: number; height: number },
): { x: number; y: number } {
  const x = Math.round(point.x + displayBounds.x - windowSize.width / 2);
  const y = Math.round(point.y + displayBounds.y + SELECTION_GAP);
  return {
    x: Math.min(Math.max(x, workArea.x), workArea.x + workArea.width - windowSize.width),
    y: Math.min(Math.max(y, workArea.y), workArea.y + workArea.height - windowSize.height),
  };
}

export function clampContentSize(
  size: { width: number; height: number },
  workArea: { width: number; height: number },
  margin: number,
  maxSize: { width: number; height: number },
): { width: number; height: number } {
  return {
    width: Math.min(size.width, maxSize.width, workArea.width - margin),
    height: Math.min(size.height, maxSize.height, workArea.height - margin),
  };
}

export function positionReplyBarSize(
  anchor: { x: number; y: number },
  workArea: { x: number; y: number; width: number; height: number },
  size: { width: number; height: number },
  barSize: { width: number; height: number },
): { x: number; y: number; placement: ReplyBarPlacement } {
  const areaX = finiteRound(workArea.x);
  const areaY = finiteRound(workArea.y);
  const areaWidth = Math.max(1, finiteFloor(workArea.width, 1));
  const areaHeight = Math.max(1, finiteFloor(workArea.height, 1));
  const width = clamp(finiteRound(size.width, 1), 1, areaWidth);
  const height = clamp(finiteRound(size.height, 1), 1, areaHeight);
  const barHeight = clamp(finiteRound(barSize.height, 1), 1, areaHeight);
  const anchorX = finiteRound(anchor.x);
  const anchorY = finiteRound(anchor.y);
  const expanded = height > barHeight + 20;
  const extraHeight = Math.max(0, height - barHeight);
  const aboveSpace = anchorY - areaY;
  const belowSpace = areaY + areaHeight - anchorY - barHeight;
  const placement: ReplyBarPlacement = !expanded
    ? "above"
    : aboveSpace >= extraHeight || aboveSpace >= belowSpace
      ? "above"
      : "below";
  const barWidth = finiteRound(barSize.width, width);
  const centeredX = anchorX + (barWidth - width) / 2;
  const x = clamp(finiteRound(centeredX), areaX, areaX + areaWidth - width);
  const preferredY = placement === "above" ? anchorY + barHeight - height : anchorY;
  const y = clamp(finiteRound(preferredY), areaY, areaY + areaHeight - height);
  return { x, y, placement };
}

export function clampWindowBoundsToWorkArea(
  bounds: { x: number; y: number; width: number; height: number },
  workArea: { x: number; y: number; width: number; height: number },
): { x: number; y: number; width: number; height: number } {
  const areaX = finiteRound(workArea.x);
  const areaY = finiteRound(workArea.y);
  const areaRight = areaX + Math.max(1, finiteFloor(workArea.width, 1));
  const areaBottom = areaY + Math.max(1, finiteFloor(workArea.height, 1));
  const width = Math.max(1, finiteRound(bounds.width, 1));
  const height = Math.max(1, finiteRound(bounds.height, 1));
  const maxX = Math.max(areaX, areaRight - width);
  const maxY = Math.max(areaY, areaBottom - height);
  return {
    x: clamp(finiteRound(bounds.x), areaX, maxX),
    y: clamp(finiteRound(bounds.y), areaY, maxY),
    width,
    height,
  };
}

/**
 * 允许窗口部分移出容器（显示器），但要求窗口内 `keep` 区域与容器的交集面积
 * 至少为 `keep` 面积的 `minVisibleRatio`。用于桌宠这类允许贴边/半出屏、
 * 但必须保留可抓取区域拖回的场景：单边最多移出 80%，角落按等比例保留更大块。
 */
export function clampWindowBoundsKeepingVisibleArea(
  bounds: { x: number; y: number; width: number; height: number },
  keep: { x: number; y: number; width: number; height: number },
  visibleArea: { x: number; y: number; width: number; height: number },
  minVisibleRatio: number,
): { x: number; y: number; width: number; height: number } {
  const areaX = finiteRound(visibleArea.x);
  const areaY = finiteRound(visibleArea.y);
  const areaWidth = Math.max(1, finiteFloor(visibleArea.width, 1));
  const areaHeight = Math.max(1, finiteFloor(visibleArea.height, 1));
  const areaRight = areaX + areaWidth;
  const areaBottom = areaY + areaHeight;
  const width = Math.max(1, finiteRound(bounds.width, 1));
  const height = Math.max(1, finiteRound(bounds.height, 1));
  const keepX = finiteRound(keep.x);
  const keepY = finiteRound(keep.y);
  const keepWidth = Math.max(1, finiteRound(keep.width, 1));
  const keepHeight = Math.max(1, finiteRound(keep.height, 1));
  const ratio = Math.min(1, Math.max(0, minVisibleRatio));
  if (areaWidth < keepWidth || areaHeight < keepHeight) {
    return clampWindowBoundsToWorkArea(bounds, visibleArea);
  }

  const minArea = Math.max(1, Math.ceil(keepWidth * keepHeight * ratio));
  const minSpanX = Math.max(1, Math.min(keepWidth, Math.ceil(keepWidth * ratio)));
  const minSpanY = Math.max(1, Math.min(keepHeight, Math.ceil(keepHeight * ratio)));
  let keepStartX = clampKeepStart(
    finiteRound(bounds.x) + keepX,
    keepWidth,
    areaX,
    areaRight,
    minSpanX,
  );
  let keepStartY = clampKeepStart(
    finiteRound(bounds.y) + keepY,
    keepHeight,
    areaY,
    areaBottom,
    minSpanY,
  );
  let spanX = overlapSpan(keepStartX, keepWidth, areaX, areaRight);
  let spanY = overlapSpan(keepStartY, keepHeight, areaY, areaBottom);

  if (spanX * spanY < minArea) {
    // 两个方向同时越界：按等比例放大可见宽高，直到交集面积达标（角落保留 44.7%×44.7%）。
    const factor = Math.sqrt(minArea / (spanX * spanY));
    let targetX = spanX * factor;
    let targetY = spanY * factor;
    if (targetX > keepWidth) {
      targetX = keepWidth;
      targetY = minArea / keepWidth;
    }
    if (targetY > keepHeight) {
      targetY = keepHeight;
      targetX = minArea / keepHeight;
    }
    spanX = Math.min(keepWidth, Math.ceil(targetX));
    spanY = Math.min(keepHeight, Math.ceil(targetY));
    while (spanX * spanY < minArea && (spanX < keepWidth || spanY < keepHeight)) {
      if (spanX <= spanY && spanX < keepWidth) spanX += 1;
      else spanY += 1;
    }
    keepStartX = positionedKeepStart(keepStartX, spanX, keepWidth, areaX, areaRight);
    keepStartY = positionedKeepStart(keepStartY, spanY, keepHeight, areaY, areaBottom);
  }

  return {
    x: keepStartX - keepX,
    y: keepStartY - keepY,
    width,
    height,
  };
}

function clampKeepStart(
  start: number,
  size: number,
  low: number,
  high: number,
  minSpan: number,
): number {
  const minStart = low + minSpan - size;
  const maxStart = Math.max(minStart, high - minSpan);
  return clamp(start, minStart, maxStart);
}

function overlapSpan(start: number, size: number, low: number, high: number): number {
  return Math.max(0, Math.min(start + size, high) - Math.max(start, low));
}

function positionedKeepStart(
  previousStart: number,
  span: number,
  size: number,
  low: number,
  high: number,
): number {
  if (previousStart < low) return low + span - size;
  if (previousStart + size > high) return high - span;
  return previousStart;
}

export function replyBarAnchorFromBounds(
  bounds: { x: number; y: number; width: number; height: number },
  barSize: { width: number; height: number },
  placement: ReplyBarPlacement,
): { x: number; y: number } {
  return {
    x: bounds.x + Math.round((bounds.width - barSize.width) / 2),
    y: placement === "above" ? bounds.y + bounds.height - barSize.height : bounds.y,
  };
}

function finiteRound(value: number, fallback = 0): number {
  return Number.isFinite(value) ? Math.round(value) : fallback;
}

function finiteFloor(value: number, fallback: number): number {
  return Number.isFinite(value) ? Math.floor(value) : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
