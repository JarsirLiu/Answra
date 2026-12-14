/**
 * 气泡文本投影：气泡是预览，不是正文。
 *
 * 去代码围栏与行内代码、链接语法，折叠空白，并按字符数截断（不切断代理对）。
 * 不解析 Markdown 结构，也不负责排版；溢出由 CSS 行数钳制兜底。
 */
const CODE_FENCE = /```[\s\S]*?```/g;
const INLINE_CODE = /`[^`\n]*`/g;
const MARKDOWN_LINK = /\[([^\]\n]*)\]\([^)\s]*\)/g;
const BARE_URL = /https?:\/\/\S+/g;
const WHITESPACE = /\s+/g;

export const PET_BUBBLE_MAX_CHARS = 140;

export function toBubbleText(text: string, max = PET_BUBBLE_MAX_CHARS): string {
  const flattened = text
    .replace(CODE_FENCE, " [代码] ")
    .replace(INLINE_CODE, " ")
    .replace(MARKDOWN_LINK, "$1")
    .replace(BARE_URL, " ")
    .replace(WHITESPACE, " ")
    .trim();
  const characters = [...flattened];
  if (characters.length <= max) return flattened;
  return `${characters.slice(0, max).join("").trimEnd()}…`;
}
