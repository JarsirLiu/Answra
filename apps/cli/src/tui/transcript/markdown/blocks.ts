/** 终端 Markdown 分块解析：代码围栏与 GFM 表格优先，其余按行分类；不依赖 Ink。 */
import { type MarkdownTable, parseTableAt } from "./table";

export type LineVariant = "text" | "heading" | "list" | "quote" | "rule";

export interface CodeLine {
  id: string;
  text: string;
}

export type MarkdownBlock =
  | { id: string; kind: "line"; text: string; variant: LineVariant }
  | { id: string; kind: "code"; language?: string; lines: CodeLine[] }
  | { id: string; kind: "table"; table: MarkdownTable };

/** 围栏判断只在这里定义：归一化与分块解析必须用同一套边界。 */
const FENCE_OPEN_RE = /^\s*```(.*)$/;
const FENCE_CLOSE_RE = /^\s*```\s*$/;
const LINE_BREAK_RE = /\r?\n/;

/**
 * 模型常把正文以 1–5 个换行收尾，逐行渲染会把这些换行画成空白行。
 * 终端投影只保留段落之间的一个空行：去掉首尾空行，围栏外的连续空行压成一行；
 * 围栏代码块里的空行是内容，原样保留。`\r\n` 统一成 `\n`，避免 Windows 粘贴文本留下 `\r`。
 */
export function normalizeMarkdownText(text: string): string {
  const lines: string[] = [];
  let inFence = false;
  let pendingBlank = false;
  for (const raw of text.split(LINE_BREAK_RE)) {
    if (!inFence && raw.trim().length === 0) {
      if (lines.length > 0) pendingBlank = true;
      continue;
    }
    if (pendingBlank) {
      lines.push("");
      pendingBlank = false;
    }
    lines.push(raw);
    // 与 parseMarkdownBlocks 一致：任意 ``` 开头开围栏，只有裸 ``` 收围栏。
    if (inFence) {
      if (FENCE_CLOSE_RE.test(raw)) inFence = false;
    } else if (FENCE_OPEN_RE.test(raw)) {
      inFence = true;
    }
  }
  return lines.join("\n");
}

export function parseMarkdownBlocks(text: string): MarkdownBlock[] {
  const source = normalizeMarkdownText(text).split("\n");
  const blocks: MarkdownBlock[] = [];
  let nextId = 0;
  let index = 0;

  while (index < source.length) {
    const raw = source[index] ?? "";
    const fence = raw.match(FENCE_OPEN_RE);
    if (fence !== null) {
      const language = fence[1]?.trim();
      const lines: CodeLine[] = [];
      index += 1;
      while (index < source.length && !FENCE_CLOSE_RE.test(source[index] ?? "")) {
        lines.push({ id: `code-${nextId}-${lines.length}`, text: source[index] ?? "" });
        index += 1;
      }
      // 跳过闭合围栏；未闭合时 index 已越过末尾，直接收口为代码块。
      index += 1;
      blocks.push({
        id: `block-${nextId++}`,
        kind: "code",
        ...(language === undefined || language === "" ? {} : { language }),
        lines,
      });
      continue;
    }

    const table = parseTableAt(source, index);
    if (table !== undefined) {
      blocks.push({ id: `block-${nextId++}`, kind: "table", table: table.table });
      index = table.nextIndex;
      continue;
    }

    blocks.push(classifyLine(raw, `block-${nextId++}`));
    index += 1;
  }

  return blocks;
}

function classifyLine(raw: string, id: string): MarkdownBlock {
  if (/^\s*(---+|\*\*\*+)\s*$/.test(raw))
    return { id, kind: "line", text: "─".repeat(40), variant: "rule" };
  const heading = raw.match(/^\s{0,3}#{1,6}\s+(.*)$/);
  if (heading !== null) return { id, kind: "line", text: heading[1] ?? "", variant: "heading" };
  const quote = raw.match(/^\s*>\s?(.*)$/);
  if (quote !== null) return { id, kind: "line", text: `│ ${quote[1] ?? ""}`, variant: "quote" };
  const list = raw.match(/^(\s*)[-*]\s+(.*)$/);
  if (list !== null)
    return {
      id,
      kind: "line",
      text: `${list[1] ?? ""}• ${list[2] ?? ""}`,
      variant: "list",
    };
  return { id, kind: "line", text: raw, variant: "text" };
}
