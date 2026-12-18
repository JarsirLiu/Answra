import type { PetSpeechTone } from "@answra/shared";
import { useLayoutEffect, useRef } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

interface PetBubbleProps {
  text: string;
  tone: PetSpeechTone;
}

/**
 * 单行气泡里只保留行内语义：块级标签全部压成 span/strong，
 * 不在透明置顶窗口里铺开多行排版。
 */
const BUBBLE_MARKDOWN_COMPONENTS: Components = {
  p: ({ children }) => <span>{children}</span>,
  h1: ({ children }) => <strong>{children}</strong>,
  h2: ({ children }) => <strong>{children}</strong>,
  h3: ({ children }) => <strong>{children}</strong>,
  h4: ({ children }) => <strong>{children}</strong>,
  h5: ({ children }) => <strong>{children}</strong>,
  h6: ({ children }) => <strong>{children}</strong>,
  ul: ({ children }) => <span>{children}</span>,
  ol: ({ children }) => <span>{children}</span>,
  li: ({ children }) => <span className="pet-bubble-item">{children}</span>,
  blockquote: ({ children }) => <span>{children}</span>,
  pre: ({ children }) => <span>{children}</span>,
  code: ({ children }) => <code className="pet-bubble-code">{children}</code>,
  a: ({ children }) => <span className="pet-bubble-link">{children}</span>,
  img: ({ alt }) => <span>{alt ?? ""}</span>,
  br: () => <span> </span>,
  hr: () => <span> </span>,
  table: ({ children }) => <span>{children}</span>,
  thead: ({ children }) => <span>{children}</span>,
  tbody: ({ children }) => <span>{children}</span>,
  tr: ({ children }) => <span className="pet-bubble-row">{children}</span>,
  th: ({ children }) => <span className="pet-bubble-cell">{children}</span>,
  td: ({ children }) => <span className="pet-bubble-cell">{children}</span>,
};

/**
 * 桌宠气泡：渲染投影后的单行 Markdown，只露出最新文本的末尾。
 *
 * 正文仍在面板里，这里是预览，所以对读屏隐藏，避免与 `aria-live` 的状态标签重复播报。
 * 宽度内放不下时保留末尾并在左侧补 `…`，不换行也不累积历史文本。
 */
export function PetBubble({ text, tone }: PetBubbleProps) {
  const bubbleRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const bubble = bubbleRef.current;
    const content = contentRef.current;
    if (bubble === null || content === null) return;
    const sync = () => {
      const style = getComputedStyle(bubble);
      const maxWidth = Number.parseFloat(style.maxWidth);
      const horizontalInset =
        numeric(style.paddingLeft) +
        numeric(style.paddingRight) +
        numeric(style.borderLeftWidth) +
        numeric(style.borderRightWidth);
      const available = Number.isFinite(maxWidth) ? maxWidth - horizontalInset : Infinity;
      const overflow = content.getBoundingClientRect().width > available + 0.5;
      if (overflow) bubble.dataset.overflow = "true";
      else delete bubble.dataset.overflow;
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  return (
    <div aria-hidden="true" className="pet-bubble" data-tone={tone} ref={bubbleRef}>
      <span className="pet-bubble-ellipsis">…</span>
      <span className="pet-bubble-body">
        <span className="pet-bubble-content" ref={contentRef}>
          <ReactMarkdown components={BUBBLE_MARKDOWN_COMPONENTS} remarkPlugins={[remarkGfm]}>
            {text}
          </ReactMarkdown>
        </span>
      </span>
    </div>
  );
}

function numeric(value: string | undefined): number {
  const parsed = Number.parseFloat(value ?? "");
  return Number.isFinite(parsed) ? parsed : 0;
}
