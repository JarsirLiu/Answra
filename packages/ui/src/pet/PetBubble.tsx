import type { PetSpeechTone } from "@answra/shared";

interface PetBubbleProps {
  text: string;
  tone: PetSpeechTone;
}

/**
 * 桌宠气泡：只显示投影好的单行短文本。
 *
 * 正文仍在面板里，这里是预览，所以对读屏隐藏，避免与 `aria-live` 的状态标签重复播报。
 * 上游已保留最新一段并按单行预算截断，这里不做滚动或多行排版。
 */
export function PetBubble({ text, tone }: PetBubbleProps) {
  return (
    <p aria-hidden="true" className="pet-bubble" data-tone={tone}>
      {text}
    </p>
  );
}
