/**
 * `read` 图片分支的裁剪几何：纯函数，不触碰解码器与文件系统。
 *
 * `region` 使用图片当前显示方向下的像素绝对坐标 `[x1, y1, x2, y2]`；
 * 两个角点可以任意顺序给出，`pad` 是区域宽高的百分比（0–100，默认 20），
 * 外扩后与图片边界求交，空区域直接报错。
 */
import type { ImageSize } from "../../../../image/transform";

export const DEFAULT_REGION_PAD = 20;

export interface ImageRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export function resolveImageRegion(input: {
  region: readonly number[];
  pad?: number;
  size: ImageSize;
}): ImageRegion {
  if (input.region.length !== 4) throw new Error("region 必须是 [x1,y1,x2,y2] 四个整数");
  const values = input.region.map((value) => {
    if (!Number.isFinite(value)) throw new Error("region 坐标必须是有限数值");
    return Math.trunc(value);
  });
  const [ax = 0, ay = 0, bx = 0, by = 0] = values;

  const padPercent = clamp(Math.trunc(input.pad ?? DEFAULT_REGION_PAD), 0, 100);
  const left = Math.min(ax, bx);
  const right = Math.max(ax, bx);
  const top = Math.min(ay, by);
  const bottom = Math.max(ay, by);
  const padX = Math.round(((right - left) * padPercent) / 100);
  const padY = Math.round(((bottom - top) * padPercent) / 100);

  const x1 = clamp(left - padX, 0, input.size.width);
  const y1 = clamp(top - padY, 0, input.size.height);
  const x2 = clamp(right + padX, 0, input.size.width);
  const y2 = clamp(bottom + padY, 0, input.size.height);
  if (x2 - x1 <= 0 || y2 - y1 <= 0)
    throw new Error(
      `裁剪区域为空：region ${ax},${ay},${bx},${by} 不在图片 ${input.size.width}×${input.size.height} 范围内`,
    );

  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
