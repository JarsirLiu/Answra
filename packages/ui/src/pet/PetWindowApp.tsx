import type { DesktopBridge, PetAction, PetActorView } from "@answra/shared";
import { MessagesSquare } from "lucide-react";
import { type MouseEvent, useEffect, useRef } from "react";
import { ICON_SM } from "../tokens";
import { PetBubble } from "./PetBubble";
import { PetStage } from "./PetStage";
import { PET_STATE_LABELS } from "./petView";
import { usePetScene } from "./usePetScene";
import { usePetSpeech } from "./usePetSpeech";

/** 单击与双击的区分窗口，需小于系统双击间隔（约 500ms）。 */
const PET_CLICK_DELAY_MS = 240;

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

/** 独立桌宠渲染器：只消费 main 推来的场景，不订阅 transcript。 */
export function PetWindowApp({ bridge }: PetWindowAppProps) {
  const platform = bridge ?? (globalThis as { answra?: DesktopBridge }).answra;
  const scene = usePetScene(platform);
  const primary = primaryActorOf(scene);
  const state = primary?.state ?? "idle";
  const speech = usePetSpeech(platform, primary?.actorId ?? "");
  const ignoreRef = useRef(true);
  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    platform?.setPetPassthrough?.(true);
  }, [platform]);

  // 透明窗口默认放行鼠标；指针进入角色/气泡区域时才收回穿透。
  // 用 elementFromPoint 而不是事件目标：ignore+forward 下不同 Chromium 版本的 target 不一致。
  useEffect(() => {
    const setPassthrough = (ignore: boolean) => {
      if (ignoreRef.current === ignore) return;
      ignoreRef.current = ignore;
      platform?.setPetPassthrough?.(ignore);
    };
    const onPointerMove = (event: PointerEvent) => {
      const element = document.elementFromPoint(event.clientX, event.clientY);
      setPassthrough(element?.closest("[data-pet-hit]") == null);
    };
    document.addEventListener("pointermove", onPointerMove);
    return () => document.removeEventListener("pointermove", onPointerMove);
  }, [platform]);

  useEffect(
    () => () => {
      if (clickTimerRef.current !== undefined) clearTimeout(clickTimerRef.current);
    },
    [],
  );

  function send(action: PetAction) {
    platform?.sendPetAction?.(action);
  }

  function cancelPendingOpen(): void {
    if (clickTimerRef.current === undefined) return;
    clearTimeout(clickTimerRef.current);
    clickTimerRef.current = undefined;
  }

  // 双击会先派发两次 click；延后单击，双击时取消，避免「打开面板 + 截图」同时发生。
  function onClick(): void {
    if (clickTimerRef.current !== undefined || primary === undefined) return;
    clickTimerRef.current = setTimeout(() => {
      clickTimerRef.current = undefined;
      send({ type: "focus", actorId: primary.actorId });
    }, PET_CLICK_DELAY_MS);
  }

  function onDoubleClick(): void {
    cancelPendingOpen();
    send({ type: "capture" });
  }

  function onContextMenu(event: MouseEvent) {
    event.preventDefault();
    cancelPendingOpen();
    send(primary === undefined ? { type: "menu" } : { type: "menu", actorId: primary.actorId });
  }

  return (
    <main className="pet-window-root" data-state={state}>
      {speech === undefined ? null : <PetBubble text={speech.text} tone={speech.tone} />}
      <div className="pet-hit" data-pet-hit="true">
        <button
          aria-live="polite"
          className="pet-state-chip"
          onClick={onClick}
          onContextMenu={onContextMenu}
          onDoubleClick={onDoubleClick}
          title="点击打开，双击截图提问"
          type="button"
        >
          <span aria-hidden="true" className="pet-state-dot" />
          {PET_STATE_LABELS[state]}
        </button>
        <PetStage state={state} />
        <button
          aria-label="打开对话"
          className="pet-open-badge"
          onClick={onClick}
          onContextMenu={onContextMenu}
          onDoubleClick={onDoubleClick}
          title="点击打开，双击截图提问"
          type="button"
        >
          <MessagesSquare aria-hidden="true" size={ICON_SM} />
        </button>
      </div>
    </main>
  );
}
