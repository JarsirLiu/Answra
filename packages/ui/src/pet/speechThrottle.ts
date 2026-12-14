/**
 * 气泡发送节流：同一 actor 的非收口文本 200ms 合并一次，`final` 立即发。
 *
 * 纯计时逻辑，不读 React、不读桥；`usePetSpeechPublisher` 只把订阅接进来。
 */
import type { PetSpeechDraft } from "@answra/shared";

export const PET_SPEECH_THROTTLE_MS = 200;

export interface SpeechThrottle {
  push(draft: PetSpeechDraft): void;
  /** 组件卸载时清掉未发出的文本与计时器。 */
  dispose(): void;
}

export function createSpeechThrottle(
  send: (draft: PetSpeechDraft) => void,
  delayMs = PET_SPEECH_THROTTLE_MS,
): SpeechThrottle {
  const pending = new Map<string, PetSpeechDraft>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  function flush(actorId: string): void {
    const timer = timers.get(actorId);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(actorId);
    const draft = pending.get(actorId);
    pending.delete(actorId);
    if (draft !== undefined) send(draft);
  }

  return {
    push(draft) {
      pending.set(draft.actorId, draft);
      if (draft.final) {
        flush(draft.actorId);
        return;
      }
      if (timers.has(draft.actorId)) return;
      timers.set(
        draft.actorId,
        setTimeout(() => flush(draft.actorId), delayMs),
      );
    },
    dispose() {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      pending.clear();
    },
  };
}
