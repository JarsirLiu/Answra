/**
 * 气泡文本的中立事实层：领域发布原始文本，组合根负责投影、节流与跨进程发送。
 *
 * 与 `activityFacts` 不同，这里没有快照：气泡是点对点的短事件，晚到的旧文本没有
 * 回放价值。事实层不 import `pet/**`，也不认识 `DesktopBridge`。
 */
import type { PetSpeechDraft } from "@answra/shared";

type SpeechListener = (draft: PetSpeechDraft) => void;

const listeners = new Set<SpeechListener>();

/** 领域在自己的 effect 里发布；订阅方只收增量。 */
export function publishSpeech(draft: PetSpeechDraft): void {
  for (const listener of [...listeners]) listener(draft);
}

export function subscribeSpeech(listener: SpeechListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 只给测试用：整体清空订阅者之外不保存任何状态。 */
export function resetSpeechFacts(): void {
  listeners.clear();
}
