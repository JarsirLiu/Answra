/** 虚拟 transcript 的纯布局计算：高度估算、前缀偏移和可视窗口；不依赖 Ink/React。 */
import type { ConversationMessagePart } from "@answra/shared";
import type { ConversationViewMessage } from "@answra/ui/conversation-view";
import { isToolRunning, presentToolCall } from "@answra/ui/tool-presentation";
import stringWidth from "string-width";
import type { TuiCompactionBoundary } from "./compactionBoundary";
import { normalizeMarkdownText, parseMarkdownBlocks } from "./markdown/blocks";
import { layoutMarkdownTable, TABLE_MIN_WIDTH, TABLE_SAFETY_MARGIN } from "./markdown/table";
import { groupMessageParts, type ToolGroup } from "./tool/groups/groupToolCalls";
import {
  isCollapsedDetailHidden,
  showsToolErrorLine,
  TOOL_COLLAPSED_ERROR_LINES,
  TOOL_EXPANDED_DIFF_LINES,
  TOOL_EXPANDED_TEXT_LINES,
  TOOL_PREVIEW_DIFF_LINES,
  TOOL_PREVIEW_TEXT_LINES,
  TOOL_RUNNING_TAIL_LINES,
} from "./tool/toolLayout";

const MIN_MESSAGE_HEIGHT = 1;
const TOOL_HEADER_LINES = 1;
const TOOL_RESULT_LINES = 1;
const COMPACTION_BOUNDARY_BASE_LINES = 3;
const COMPACTION_SUMMARY_MARGIN_LINES = 1;
const COMPACTION_SUMMARY_HEADER_LINES = 1;
const COMPACTION_SUMMARY_INDENT = 4;
/** 代码块与表格的 `marginY={1}`：上方固定一行；下方只在后面还有内容时才占一行。 */
const MARKDOWN_BLOCK_TOP_MARGIN_LINES = 1;
const MARKDOWN_BLOCK_BOTTOM_MARGIN_LINES = 1;

export function estimateMessageHeight(
  message: ConversationViewMessage,
  columns: number,
  expandThinking: boolean,
  expandedToolIds?: ReadonlySet<string>,
): number {
  const width = Math.max(8, columns - 2);
  if (message.role === "user") {
    const textHeight =
      message.text.length === 0 ? 0 : countMarkdownLines(message.text, width, columns);
    return Math.max(MIN_MESSAGE_HEIGHT, textHeight + 1);
  }
  const parts = message.parts ?? [];
  if (parts.length === 0) return countMarkdownLines(message.text, width, columns) + 1;
  let height = 0;
  for (const part of groupMessageParts(parts)) {
    if (part.kind === "tool-group") {
      height +=
        1 +
        estimateToolGroupHeight(
          part,
          width,
          expandThinking || expandedToolIds?.has(part.id) === true,
        );
      continue;
    }
    if (part.kind === "text") {
      height += 1 + countMarkdownLines(part.text, width, columns);
      continue;
    }
    if (part.kind === "reasoning") {
      height += 1 + (expandThinking ? countMarkdownLines(part.text, width, columns) + 1 : 1);
      continue;
    }
    height +=
      1 + estimateToolHeight(part, width, expandThinking || expandedToolIds?.has(part.id) === true);
  }
  return Math.max(MIN_MESSAGE_HEIGHT, height);
}

export function estimateCompactionBoundaryHeight(
  boundary: TuiCompactionBoundary,
  columns: number,
  expanded: boolean,
): number {
  if (boundary.summary === undefined || !expanded) return COMPACTION_BOUNDARY_BASE_LINES;
  const width = Math.max(8, columns - COMPACTION_SUMMARY_INDENT);
  return (
    COMPACTION_BOUNDARY_BASE_LINES +
    COMPACTION_SUMMARY_MARGIN_LINES +
    COMPACTION_SUMMARY_HEADER_LINES +
    countTextLines(boundary.summary, width)
  );
}

export function countTextLines(text: string, columns: number): number {
  if (text.length === 0) return 1;
  let total = 0;
  for (const line of text.split("\n")) {
    const width = stringWidth(line);
    total += Math.max(1, Math.ceil(width / Math.max(1, columns)));
  }
  return total;
}

/**
 * Markdown 投影的实际渲染行数：表格按与 `<MarkdownText/>` 相同的列宽布局，
 * 代码块与表格计入 `marginY={1}` 的上方留白，下方留白只在后面还有内容时占行；
 * 没有 `|`/围栏时退回纯文本估算。
 */
export function countMarkdownLines(text: string, width: number, columns: number): number {
  const normalized = normalizeMarkdownText(text);
  if (!normalized.includes("|") && !normalized.includes("```")) {
    return countTextLines(normalized, width);
  }
  const tableWidth = Math.max(TABLE_MIN_WIDTH, columns - TABLE_SAFETY_MARGIN);
  const blocks = parseMarkdownBlocks(normalized);
  let total = 0;
  for (const [index, block] of blocks.entries()) {
    if (block.kind === "line") {
      total += countTextLines(block.text, width);
      continue;
    }
    total += MARKDOWN_BLOCK_TOP_MARGIN_LINES;
    if (index < blocks.length - 1) total += MARKDOWN_BLOCK_BOTTOM_MARGIN_LINES;
    if (block.kind === "code") {
      if (block.language !== undefined && block.language.length > 0) {
        total += countTextLines(block.language, width);
      }
      for (const line of block.lines) total += countTextLines(line.text, width);
      continue;
    }
    total += layoutMarkdownTable(block.table, tableWidth).length;
  }
  return Math.max(1, total);
}

export function buildOffsets(heights: readonly number[]): number[] {
  const offsets = [0];
  for (const height of heights) {
    const previous = offsets[offsets.length - 1] ?? 0;
    offsets.push(previous + Math.max(1, height));
  }
  return offsets;
}

export function messageMeasureKey(message: ConversationViewMessage): string {
  let key = `${message.text.length}:${message.parts?.length ?? 0}`;
  for (const part of message.parts ?? []) {
    if (part.kind === "tool") {
      const outputLength = typeof part.output === "string" ? part.output.length : 0;
      key += `|${part.kind}:${part.state}:${outputLength}:${part.errorText?.length ?? 0}`;
    } else {
      key += `|${part.kind}:${part.text.length}`;
    }
  }
  return key;
}

export interface VirtualWindow {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly offsetWithin: number;
}

export function findVirtualWindow(
  offsets: readonly number[],
  scrollTop: number,
  viewportHeight: number,
  overscan: number,
): VirtualWindow {
  const itemCount = Math.max(0, offsets.length - 1);
  if (itemCount === 0) return { startIndex: 0, endIndex: 0, offsetWithin: 0 };
  const totalHeight = offsets[itemCount] ?? 0;
  const maxScrollTop = Math.max(0, totalHeight - Math.max(1, viewportHeight));
  const clamped = Math.max(0, Math.min(scrollTop, maxScrollTop));
  const first = findIndexAtOrBefore(offsets, clamped);
  const startIndex = Math.max(0, first - 1);
  let endIndex = Math.max(
    startIndex + 1,
    findIndexAtOrBefore(offsets, clamped + viewportHeight) + 1,
  );
  if (endIndex > itemCount) endIndex = itemCount;
  const overscanEnd = clamped + viewportHeight + overscan;
  while (endIndex < itemCount && (offsets[endIndex] ?? overscanEnd) < overscanEnd) endIndex += 1;
  return { startIndex, endIndex, offsetWithin: clamped - (offsets[startIndex] ?? 0) };
}

export function maxScrollTop(totalHeight: number, viewportHeight: number): number {
  return Math.max(0, totalHeight - Math.max(1, viewportHeight));
}

function findIndexAtOrBefore(offsets: readonly number[], value: number): number {
  let low = 0;
  let high = offsets.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((offsets[middle] ?? value) <= value) low = middle;
    else high = middle - 1;
  }
  return Math.min(low, Math.max(0, offsets.length - 2));
}

type ToolPartShape = Extract<ConversationMessagePart, { kind: "tool" }>;

function estimateToolGroupHeight(group: ToolGroup, width: number, expanded: boolean): number {
  if (!expanded) return TOOL_HEADER_LINES;
  let height = TOOL_HEADER_LINES;
  for (const part of group.parts) height += estimateToolHeight(part, width, true);
  return height;
}

function estimateToolHeight(part: ToolPartShape, width: number, expanded: boolean): number {
  const presentation = presentToolCall({
    toolName: part.toolName,
    state: part.state,
    input: part.input,
    inputText: part.inputText,
    output: part.output,
    errorText: part.errorText,
    title: part.title,
  });
  let height = TOOL_HEADER_LINES;
  if (showsToolErrorLine(presentation)) {
    const errorText = presentation.errorText?.trim() ?? "";
    const errorLines = errorText.length === 0 ? 1 : errorText.split("\n").length;
    const shown = expanded ? errorLines : Math.min(errorLines, TOOL_COLLAPSED_ERROR_LINES);
    height += Math.max(1, shown);
    // 被截断时显示 `+N lines` 提示；否则沿用展开提示。
    if (!expanded && errorLines > TOOL_COLLAPSED_ERROR_LINES) height += 1;
    else if (!expanded && presentation.expandable) height += 1;
  } else if (presentation.resultLine !== undefined || (presentation.expandable && !expanded)) {
    height += TOOL_RESULT_LINES;
  }
  if (presentation.details.length === 0) return height;
  if (!expanded && isCollapsedDetailHidden(presentation.category)) return height;

  for (const detail of presentation.details) {
    if (detail.kind === "text") {
      const runningTail = isToolRunning(presentation.state) && presentation.category === "command";
      const limit = expanded
        ? TOOL_EXPANDED_TEXT_LINES
        : runningTail
          ? TOOL_RUNNING_TAIL_LINES
          : TOOL_PREVIEW_TEXT_LINES;
      const lineCount = detail.text.split("\n").length;
      height += Math.min(limit, countTextLines(detail.text, width));
      if (detail.label !== undefined) height += 1;
      if (lineCount > limit || detail.truncated) height += 1;
      continue;
    }
    if (detail.kind === "diff") {
      const lines = detail.diff.hunks.reduce((total, hunk) => total + 1 + hunk.lines.length, 0);
      const limit = expanded ? TOOL_EXPANDED_DIFF_LINES : TOOL_PREVIEW_DIFF_LINES;
      height += Math.min(limit, lines);
      if (lines > limit || detail.diff.truncated) height += 1;
      continue;
    }
    height += 1;
  }
  return height;
}
