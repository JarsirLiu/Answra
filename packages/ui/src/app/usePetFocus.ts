import type { DesktopBridge, PetAction, PetMode } from "@answra/shared";
import { useEffect, useRef } from "react";
import type { Panel } from "../model";
import { useActorCatalog } from "../session/actorCatalog";

export interface PetFocusHandlers {
  /** 当前模式：未知 actor 时用它决定落到哪个面板。 */
  mode: PetMode;
  openPanel: (panel: Panel) => void;
  triggerScreenshot: () => void;
  /**
   * 以对话模式打开面板。桌宠入口必须先切模式再开面板：面试引导的可见性由
   * `mode === "interview"` 决定，只开面板会落到「当前版本不支持」占位页。
   */
  openChat: () => void;
  /** 以面试模式打开面板，加载引导/资料整理/演练的真实面试流程。 */
  openInterview: () => void;
  /** 桌面提供浏览器浮窗入口时传入；没有实现时入口点击为空操作。 */
  openBrowser?: (() => void) | undefined;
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
      if (action.type === "chat") {
        current.openChat();
        return;
      }
      if (action.type === "interview") {
        current.openInterview();
        return;
      }
      if (action.type === "browser") {
        current.openBrowser?.();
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
      // 聚焦某个 actor 也要让模式与面板一致，否则面试 actor 会落进占位页。
      if (mode === "interview") current.openInterview();
      else current.openChat();
      if (action.conversationId !== undefined) {
        current.selectConversation?.(action.conversationId);
      }
    });
  }, [bridge]);
}
