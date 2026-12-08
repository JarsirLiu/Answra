/** 面板与命令候选行共用的显示宽度计算：截断、补齐与定高折行，不读取终端或组件状态。 */
import stringWidth from "string-width";

const ELLIPSIS = "…";
const MIN_USAGE_COLUMNS = 12;
const MAX_USAGE_RATIO = 0.4;
const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function truncateToWidth(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (stringWidth(text) <= maxWidth) return text;
  const limit = Math.max(0, maxWidth - stringWidth(ELLIPSIS));
  let result = "";
  let width = 0;
  for (const { segment } of graphemeSegmenter.segment(text)) {
    const segmentWidth = stringWidth(segment);
    if (width + segmentWidth > limit) break;
    result += segment;
    width += segmentWidth;
  }
  return `${result}${ELLIPSIS}`;
}

export function padToWidth(text: string, width: number): string {
  return `${text}${" ".repeat(Math.max(0, width - stringWidth(text)))}`;
}

/**
 * 按显示宽度硬折行，固定返回 `lineCount` 行；不足补空串，超出部分在末行以省略号收尾。
 * 用于详情区等高度固定的位置，避免随文本长短改变面板高度。
 */
export function wrapToLines(text: string, width: number, lineCount: number): string[] {
  const columns = Math.max(1, width);
  const limit = Math.max(1, lineCount);
  const lines: string[] = [];
  let line = "";
  let lineWidth = 0;
  for (const { segment } of graphemeSegmenter.segment(text)) {
    const segmentWidth = stringWidth(segment);
    if (lineWidth + segmentWidth > columns) {
      if (lines.length === limit - 1) {
        lines.push(truncateToWidth(`${line}${segment}`, columns));
        while (lines.length < limit) lines.push("");
        return lines;
      }
      lines.push(line);
      line = "";
      lineWidth = 0;
    }
    line += segment;
    lineWidth += segmentWidth;
  }
  lines.push(line);
  while (lines.length < limit) lines.push("");
  return lines;
}

export function commandUsageColumn(usages: readonly string[], availableColumns: number): number {
  const longest = usages.reduce((max, usage) => Math.max(max, stringWidth(usage)), 0);
  const cap = Math.max(1, Math.floor(availableColumns * MAX_USAGE_RATIO));
  return Math.max(1, Math.min(cap, Math.max(MIN_USAGE_COLUMNS, longest + 2)));
}
