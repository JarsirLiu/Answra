/**
 * 动作路由：白名单 + `actorId` 归属校验，只产出意图，不弹菜单、不碰窗口。
 */
import type { PetAction, PetLayout } from "@answra/shared";

export type PetActionResolution =
  | { kind: "forward"; action: PetAction }
  | { kind: "menu"; actorId?: string }
  | { kind: "entries" }
  | { kind: "layout"; layout: PetLayout }
  | { kind: "ignore" };

/** `hasActor` 由注册表提供；未知 actor 的意图一律忽略，避免把任意 id 转发给面板。 */
export function resolvePetAction(
  action: PetAction,
  hasActor: (actorId: string) => boolean,
): PetActionResolution {
  switch (action.type) {
    case "focus":
      return action.actorId === undefined || hasActor(action.actorId)
        ? { kind: "forward", action }
        : { kind: "ignore" };
    case "menu":
      if (action.actorId !== undefined && !hasActor(action.actorId)) return { kind: "ignore" };
      return action.actorId === undefined
        ? { kind: "menu" }
        : { kind: "menu", actorId: action.actorId };
    case "entries":
      return { kind: "entries" };
    case "layout":
      return { kind: "layout", layout: action.layout };
    case "capture":
    case "chat":
    case "interview":
    case "browser":
    case "settings":
      return { kind: "forward", action };
  }
}
