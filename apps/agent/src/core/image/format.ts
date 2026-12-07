/**
 * 面向用户的字节/像素文案：统一 1024 进制与精度。
 *
 * 只做展示，不参与预算判断；预算数字一律在 `limits.ts`。
 * 同一上限在工具错误、注入提示与工具结果里必须是同一种写法，避免出现
 * “3.75 MB / 3.8 MB / 3932160 字节”三种说法。
 */

/** 例：620 KB、1.5 MB、3.75 MB、20 MB。 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kilobytes = bytes / 1024;
  if (kilobytes < 1024) return `${trimDecimals(kilobytes)} KB`;
  return `${trimDecimals(kilobytes / 1024)} MB`;
}

/** 例：50 兆像素。 */
export function formatPixels(pixels: number): string {
  return `${Math.round(pixels / 1_000_000)} 兆`;
}

/** 最多两位小数并去掉尾随 0：20.00 → 20，3.75 → 3.75，1.50 → 1.5。 */
function trimDecimals(value: number): string {
  return value.toFixed(2).replace(/\.?0+$/, "");
}
