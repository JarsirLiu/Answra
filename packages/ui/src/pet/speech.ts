/**
 * 气泡文本投影：一行预览，不是正文。
 *
 * 去代码围栏与行内代码、链接语法，折叠空白。超长时保留**末尾**并按字符数截断
 * （不切断代理对），前面加省略号——气泡只展示最新回复的最后一小段，一行内收口。
 * 不解析 Markdown 结构，也不负责排版，单行省略由气泡 CSS 兜底。
 */
const CODE_FENCE = /```[\s\S]*?```/g;
const INLINE_CODE = /`[^`\n]*`/g;
const MARKDOWN_LINK = /\[([^\]\n]*)\]\([^)\s]*\)/g;
const BARE_URL = /https?:\/\/\S+/g;
const WHITESPACE = /\s+/g;

export const PET_BUBBLE_MAX_CHARS = 20;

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
