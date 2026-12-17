import type { DesktopBridge, PetAction, PetActorView } from "@answra/shared";
import { MessagesSquare } from "lucide-react";
import { type MouseEvent, type PointerEvent as ReactPointerEvent, useEffect, useRef } from "react";
import { ICON_SM } from "../tokens";
import { PetOffice } from "./PetOffice";
import { PetStage } from "./PetStage";
import { PET_STATE_LABELS } from "./petView";
import { usePetScene } from "./usePetScene";
import { usePetSpeech } from "./usePetSpeech";

/** 按下后位移超过该阈值才算拖动；阈值内抬起仍按单击打开功能入口。 */
const PET_DRAG_THRESHOLD_PX = 4;

interface PetDragState {
  pointerId: number;
  startX: number;
  startY: number;
  dragging: boolean;
}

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
  const dragRef = useRef<PetDragState | null>(null);
  const suppressClickRef = useRef(false);

  // 办公室整窗可交互；single 的穿透与命中由 main 轮询统一控制。
  useEffect(() => {
    platform?.setPetPassthrough?.(scene.layout !== "office");
  }, [platform, scene.layout]);

  // 桌宠窗口在拖动中卸载时收口，避免 main 继续按光标挪动已不带指针状态的窗口。
  useEffect(
    () => () => {
      if (dragRef.current?.dragging) platform?.setPetDragging?.(false);
    },
    [platform],
  );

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

  // 功能入口只由点击打开；对话固定走右下角图标直接打开当前会话。
  function openEntries(): void {
    send({ type: "entries" });
  }

  function openConversation(): void {
    send({ type: "chat" });
  }

  function onPetPointerDown(event: ReactPointerEvent<HTMLButtonElement>): void {
    if (event.button !== 0) return;
    suppressClickRef.current = false;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      dragging: false,
    };
    if (typeof event.currentTarget.setPointerCapture === "function") {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  }

  function onPetPointerMove(event: ReactPointerEvent<HTMLButtonElement>): void {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId || drag.dragging) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (Math.hypot(dx, dy) < PET_DRAG_THRESHOLD_PX) return;
    drag.dragging = true;
    platform?.setPetDragging?.(true);
  }

  function finishPetPointer(event: ReactPointerEvent<HTMLButtonElement>): void {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (drag.dragging) {
      suppressClickRef.current = true;
      platform?.setPetDragging?.(false);
    }
    if (
      typeof event.currentTarget.hasPointerCapture === "function" &&
      event.currentTarget.hasPointerCapture(event.pointerId)
    ) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function cancelPetPointer(event: ReactPointerEvent<HTMLButtonElement>): void {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (drag.dragging) {
      suppressClickRef.current = true;
      platform?.setPetDragging?.(false);
    }
  }

  function onClickPet(): void {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    openEntries();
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
          onClick={openEntries}
          onContextMenu={onContextMenu}
          title="打开功能入口"
          type="button"
        >
          <span aria-hidden="true" className="pet-state-dot" />
          {PET_STATE_LABELS[state]}
        </button>
        <button
          aria-label="打开功能入口"
          className="pet-character-button"
          onClick={onClickPet}
          onContextMenu={onContextMenu}
          onLostPointerCapture={cancelPetPointer}
          onPointerCancel={cancelPetPointer}
          onPointerDown={onPetPointerDown}
          onPointerMove={onPetPointerMove}
          onPointerUp={finishPetPointer}
          title="点击打开功能入口，拖动移动位置"
          type="button"
        >
          <PetStage state={state} />
        </button>
        <button
          aria-label="打开当前对话"
          className="pet-open-badge"
          onClick={openConversation}
          onContextMenu={onContextMenu}
          title="打开当前对话"
          type="button"
        >
          <MessagesSquare aria-hidden="true" size={ICON_SM} />
        </button>
      </div>
    </main>
  );
}
