/**
 * 气泡 Markdown 投影：把最新回复压成适合单行胶囊的 Markdown 片段，不是正文。
 *
 * 块级结构（代码围栏、标题、列表、引用、表格）折叠成一行；代码围栏压成
 * `[代码]` 标记，图片只留 alt，裸 URL 去掉。行内 Markdown（加粗、斜体、删除线、
 * 行内代码、链接文本）原样保留，由 `PetBubble` 用 Markdown 渲染器呈现。
 * 不截断字符：气泡 CSS 按宽度裁剪开头、只露出最新一行末尾。
 */
const CODE_FENCE = /(?:```|~~~)[\s\S]*?(?:(?:```|~~~)|$)/g;
const LINK_OR_IMAGE = /!?\[[^\]\n]*\]\([^)\n]*\)/g;
const IMAGE_ALT = /^!\[([^\]\n]*)\]\([^)\n]*\)$/;
const BARE_URL = /https?:\/\/\S+/g;
const HEADING = /^\s{0,3}#{1,6}\s+(.*)$/;
const HORIZONTAL_RULE = /^\s*(?:[-*_]\s*){3,}$/;
const BLOCKQUOTE_PREFIX = /^(?:\s*>\s?)+/;
const UNORDERED_LIST = /^\s*[-*+]\s+/;
const ORDERED_LIST = /^\s*(\d+)[.)]\s+/;
const TABLE_SEPARATOR = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const WHITESPACE = /\s+/g;

export function toBubbleMarkdown(text: string): string {
  const withoutFences = text.replace(CODE_FENCE, " [代码] ");
  const singleLine = withoutFences.split(/\r?\n/).map(projectLine).join(" ");
  return stripBareUrls(singleLine).replace(WHITESPACE, " ").trim();
}

function projectLine(line: string): string {
  const heading = HEADING.exec(line);
  if (heading) {
    const content = heading[1]?.trim() ?? "";
    return content.length === 0 ? " " : `**${content}**`;
  }
  if (HORIZONTAL_RULE.test(line)) return " ";
  if (TABLE_SEPARATOR.test(line)) return " ";
  const unquoted = line.replace(BLOCKQUOTE_PREFIX, "");
  if (UNORDERED_LIST.test(unquoted)) return unquoted.replace(UNORDERED_LIST, "• ");
  if (ORDERED_LIST.test(unquoted)) return unquoted;
  if (TABLE_ROW.test(unquoted)) {
    return unquoted
      .replace(/^\s*\|/, "")
      .replace(/\|\s*$/, "")
      .replace(/\s*\|\s*/g, " · ");
  }
  return unquoted;
}

function stripBareUrls(text: string): string {
  let result = "";
  let last = 0;
  for (const match of text.matchAll(LINK_OR_IMAGE)) {
    const token = match[0];
    const index = match.index ?? 0;
    result += text.slice(last, index).replace(BARE_URL, " ");
    result += token.startsWith("!") ? (IMAGE_ALT.exec(token)?.[1] ?? " ") : token;
    last = index + token.length;
  }
  return result + text.slice(last).replace(BARE_URL, " ");
}
