import type { DesktopBridge, PetSpeech } from "@answra/shared";
import { PET_SPEECH_HOLD_MS } from "@answra/shared";
import { useEffect, useState } from "react";

/**
 * pet 窗口侧的气泡订阅：只保留主工位的文本，按 `revision` 丢弃乱序，
 * 并在最后一次文本后自行清空（main 同时收起窗口）。
 */
export function usePetSpeech(
  platform: DesktopBridge | undefined,
  actorId: string,
): PetSpeech | undefined {
  const [speech, setSpeech] = useState<PetSpeech | undefined>(undefined);

  useEffect(() => {
    setSpeech(undefined);
    const subscribe = platform?.onPetSpeech;
    if (!subscribe || actorId.length === 0) return;
    return subscribe((next) => {
      if (next.actorId !== actorId) return;
      setSpeech((current) =>
        current !== undefined &&
        next.actorId === current.actorId &&
        next.revision <= current.revision
          ? current
          : next,
      );
    });
  }, [platform, actorId]);

  useEffect(() => {
    if (speech === undefined) return;
    const timer = setTimeout(() => setSpeech(undefined), PET_SPEECH_HOLD_MS);
    return () => clearTimeout(timer);
  }, [speech]);

  return speech;
}
