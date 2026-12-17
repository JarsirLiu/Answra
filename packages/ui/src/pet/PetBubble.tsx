import type { PetSpeechTone } from "@answra/shared";
import { useLayoutEffect, useRef } from "react";

interface PetBubbleProps {
  text: string;
  tone: PetSpeechTone;
}

/**
 * 桌宠气泡：只显示已经投影好的短文本。
 *
 * 正文仍在面板里，这里是预览，所以对读屏隐藏，避免与 `aria-live` 的状态标签重复播报。
 * 文本每次增长都把滚动位置贴到底部，保证流式回复里最新一行可见；上游已保留末尾。
 */
export function PetBubble({ text, tone }: PetBubbleProps) {
  const bubbleRef = useRef<HTMLParagraphElement>(null);

  // 每次提交后重新贴底：文本增长时高度变化，下一帧前必须让最新一行可见。
  useLayoutEffect(() => {
    const bubble = bubbleRef.current;
    if (bubble === null) return;
    bubble.scrollTop = bubble.scrollHeight;
  });

  return (
    <p aria-hidden="true" className="pet-bubble" data-tone={tone} ref={bubbleRef}>
      {text}
    </p>
  );
}
