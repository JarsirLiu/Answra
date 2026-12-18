import type { DesktopBridge } from "@answra/shared";
import { useEffect } from "react";
import { toBubbleMarkdown } from "../pet/speech";
import { createSpeechThrottle } from "../pet/speechThrottle";
import { subscribeSpeech } from "../session/speechFacts";

/**
 * 组合根的气泡出口：订阅领域文本 → 投影成单行 Markdown → 按 actor 节流 → 跨进程上报。
 * 领域不认识气泡，main 不认识文本来源。
 */
export function usePetSpeechPublisher(bridge: DesktopBridge | undefined, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const throttle = createSpeechThrottle((draft) => bridge?.sendPetSpeech?.(draft));
    const unsubscribe = subscribeSpeech((draft) => {
      const text = toBubbleMarkdown(draft.text);
      if (text.length === 0) return;
      throttle.push({ ...draft, text });
    });
    return () => {
      unsubscribe();
      throttle.dispose();
    };
  }, [bridge, enabled]);
}
