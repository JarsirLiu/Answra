import type { DesktopBridge, PetAction, PetMode } from "@answra/shared";
import { useEffect, useRef } from "react";
import type { Panel } from "../model";
import { useActorCatalog } from "../session/actorCatalog";

export interface PetFocusHandlers {
  /** 当前模式：未知 actor 时用它决定落到哪个面板。 */
  mode: PetMode;
  openPanel: (panel: Panel) => void;
  triggerScreenshot: () => void;
  /** 阶段④/⑤接入多会话后再传；今天只打开面板。 */
  selectConversation?: (conversationId: string) => void;
}

/**
 * pet 动作 → 现有面板入口的唯一映射点。
 *
 * main 不认识 `SurfacePanel`，只转发 `actorId`；`actorId → mode → panel` 只在这里。
 */
export function usePetFocus(bridge: DesktopBridge | undefined, handlers: PetFocusHandlers): void {
  const actors = useActorCatalog();
  const latestRef = useRef({ handlers, actors });
  latestRef.current = { handlers, actors };

  useEffect(() => {
    const subscribe = bridge?.onPetAction;
    if (!subscribe) return;
    return subscribe((action: PetAction) => {
      const { handlers: current, actors: currentActors } = latestRef.current;
      if (action.type === "capture") {
        current.triggerScreenshot();
        return;
      }
      if (action.type === "settings") {
        current.openPanel("settings");
        return;
      }
      if (action.type !== "focus") return;
      const mode =
        (action.actorId === undefined ? undefined : currentActors[action.actorId]?.mode) ??
        current.mode;
      current.openPanel(mode === "interview" ? "interview" : "chat");
      if (action.conversationId !== undefined) {
        current.selectConversation?.(action.conversationId);
      }
    });
  }, [bridge]);
}
