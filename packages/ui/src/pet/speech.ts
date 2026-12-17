/**
 * 气泡文本投影：气泡是预览，不是正文。
 *
 * 去代码围栏与行内代码、链接语法，折叠空白。超长时保留**末尾**并按字符数截断
 * （不切断代理对），前面加省略号——气泡要让人看到最新一段，而不是开头。
 * 不解析 Markdown 结构，也不负责排版；可见行数与滚动由气泡 CSS/组件收口。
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
  if (max <= 0) return "…";
  return `…${characters.slice(-max).join("").trimStart()}`;
}
