import type { DesktopBridge, PetOverlayView } from "@answra/shared";
import { type CSSProperties, useEffect, useState } from "react";
import "./PetOverlay.css";
import { PetBubble } from "./PetBubble";
import { PetEntryFan } from "./PetEntryFan";
import type { PetEntryDefinition } from "./petEntries";

interface PetOverlayAppProps {
  /** 桌面平台桥；默认使用 preload 注入的 window.answra，测试可注入 mock。 */
  bridge?: DesktopBridge;
}

const EMPTY_VIEW: PetOverlayView = {
  speech: undefined,
  entriesOpen: false,
  contentShiftX: 0,
};

/**
 * 桌宠独立浮层：只投影 main 给出的气泡/入口视图，按钮点击回传白名单动作。
 * 浮层自己不判断悬浮、不维护展开状态，也不碰宠物窗口尺寸。
 */
export function PetOverlayApp({ bridge }: PetOverlayAppProps) {
  const platform = bridge ?? (globalThis as { answra?: DesktopBridge }).answra;
  const [view, setView] = useState<PetOverlayView>(EMPTY_VIEW);

  useEffect(() => {
    platform?.requestPetOverlayState?.();
    return platform?.onPetOverlayView?.(setView);
  }, [platform]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") platform?.dismissPetOverlay?.();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [platform]);

  function onSelect(entry: PetEntryDefinition): void {
    platform?.sendPetOverlayAction?.(entry.action);
  }

  return (
    <main
      className="pet-overlay-root"
      data-entries-open={view.entriesOpen ? "true" : undefined}
      style={{ "--pet-shift-x": `${view.contentShiftX}px` } as CSSProperties}
    >
      {view.speech === undefined ? null : (
        <PetBubble text={view.speech.text} tone={view.speech.tone} />
      )}
      {view.entriesOpen ? <PetEntryFan onSelect={onSelect} /> : null}
    </main>
  );
}
