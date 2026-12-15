import type { DesktopBridge, PetAction, PetActorView } from "@answra/shared";
import { MessagesSquare } from "lucide-react";
import { type MouseEvent, useEffect } from "react";
import { ICON_SM } from "../tokens";
import { PetOffice } from "./PetOffice";
import { PetStage } from "./PetStage";
import { PET_STATE_LABELS } from "./petView";
import { usePetScene } from "./usePetScene";
import { usePetSpeech } from "./usePetSpeech";

interface PetWindowAppProps {
  /** 桌面平台桥；默认使用 preload 注入的 window.answra，测试可注入 mock。 */
  bridge?: DesktopBridge;
}

function primaryActorOf(scene: {
  primaryActorId: string;
  actors: readonly PetActorView[];
}): PetActorView | undefined {
  return scene.actors.find((actor) => actor.actorId === scene.primaryActorId) ?? scene.actors[0];
}

/**
 * 独立桌宠窗口：只画角色与状态。气泡和功能入口在独立浮层，展开时本窗口尺寸与
 * 角色位置都不变；办公室是整窗可交互场景，气泡仍由这里直接投影。
 */
export function PetWindowApp({ bridge }: PetWindowAppProps) {
  const platform = bridge ?? (globalThis as { answra?: DesktopBridge }).answra;
  const scene = usePetScene(platform);
  const primary = primaryActorOf(scene);
  const state = primary?.state ?? "idle";
  const speech = usePetSpeech(platform, primary?.actorId ?? "");

  // 办公室整窗可交互；single 的穿透与悬浮展开由 main 轮询统一控制。
  useEffect(() => {
    platform?.setPetPassthrough?.(scene.layout !== "office");
  }, [platform, scene.layout]);

  // 两个透明窗口都不保证拿到键盘焦点，任一窗口收到 Esc 都交给 main 收口。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") platform?.dismissPetOverlay?.();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [platform]);

  function send(action: PetAction) {
    platform?.sendPetAction?.(action);
  }

  // 单击宠物只打开对话；截图提问走入口组或右键菜单，双击不会触发截图。
  function onClickPet(): void {
    send({ type: "chat" });
  }

  function onContextMenu(event: MouseEvent): void {
    event.preventDefault();
    send(primary === undefined ? { type: "menu" } : { type: "menu", actorId: primary.actorId });
  }

  if (scene.layout === "office") {
    return (
      <PetOffice
        actors={scene.actors}
        onCollapse={() => send({ type: "layout", layout: "single" })}
        onFocus={(actorId) => send({ type: "focus", actorId })}
        onMenu={(actorId) => send({ type: "menu", actorId })}
        primaryActorId={scene.primaryActorId}
        speech={speech}
      />
    );
  }

  return (
    <main className="pet-window-root" data-state={state}>
      <div className="pet-hit" data-pet-hit="true">
        <button
          aria-live="polite"
          className="pet-state-chip"
          onClick={onClickPet}
          onContextMenu={onContextMenu}
          title="点击打开"
          type="button"
        >
          <span aria-hidden="true" className="pet-state-dot" />
          {PET_STATE_LABELS[state]}
        </button>
        <PetStage state={state} />
        <button
          aria-label="打开对话"
          className="pet-open-badge"
          onClick={onClickPet}
          onContextMenu={onContextMenu}
          title="打开对话"
          type="button"
        >
          <MessagesSquare aria-hidden="true" size={ICON_SM} />
        </button>
      </div>
    </main>
  );
}
