import type { RefObject } from "react";
import { useEffect } from "react";

/** 关闭来源：Escape 需要把焦点还给触发器，点击外部则不需要。 */
export type DismissReason = "pointer" | "escape";

/** 菜单打开期间：点击容器外部或按 Escape 时调用 onClose，并告知来源。 */
export function useDismissableOpen(
  containerRef: RefObject<HTMLElement | null>,
  open: boolean,
  onClose: (reason: DismissReason) => void,
) {
  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: PointerEvent) {
      if (!containerRef.current?.contains(event.target as Node)) onClose("pointer");
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose("escape");
    }
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [containerRef, open, onClose]);
}
