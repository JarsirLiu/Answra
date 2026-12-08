/** Tool row layout constants shared by Ink rendering and height estimation. */
import type { ToolPresentation } from "@answra/ui/tool-presentation";
import { RESPONSE_GUTTER, RESPONSE_GUTTER_WIDTH } from "../gutter";

export const TOOL_HEADER_WIDTH = 2;
export const TOOL_RESULT_GUTTER = RESPONSE_GUTTER;
export const TOOL_RESULT_GUTTER_WIDTH = RESPONSE_GUTTER_WIDTH;
export const TOOL_PREVIEW_TEXT_LINES = 3;
export const TOOL_PREVIEW_DIFF_LINES = 12;
export const TOOL_RUNNING_TAIL_LINES = 5;
export const TOOL_EXPANDED_TEXT_LINES = 200;
export const TOOL_EXPANDED_DIFF_LINES = 400;
export const TOOL_EXPAND_HINT = " (ctrl+o to expand)";
/** 与 Claude Code 失败行一致：折叠态最多 10 行，其余交给 Ctrl+O。 */
export const TOOL_COLLAPSED_ERROR_LINES = 10;

/**
 * 失败行由 `Error:` 表达；中断/拒绝没有失败原因，不显示错误行。
 * 渲染与高度估算必须共用这一个判定，否则滚动窗口会与实际行数漂移。
 */
export function showsToolErrorLine(
  presentation: Pick<ToolPresentation, "state" | "errorText">,
): boolean {
  return presentation.state === "failed" || presentation.errorText !== undefined;
}

/** 折叠态只保留摘要的类别；详情只在 Ctrl+O 后出现。 */
export function isCollapsedDetailHidden(category: ToolPresentation["category"]): boolean {
  return (
    category === "search" || category === "web" || category === "skill" || category === "other"
  );
}

export function textDetailLimit(expanded: boolean, runningTail: boolean): number {
  if (expanded) return TOOL_EXPANDED_TEXT_LINES;
  if (runningTail) return TOOL_RUNNING_TAIL_LINES;
  return TOOL_PREVIEW_TEXT_LINES;
}
