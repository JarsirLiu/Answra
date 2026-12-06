import type { RefObject } from "react";
import { useEffect } from "react";

/** 关闭来源：Escape 需要把焦点还给触发器，点击外部则不需要。 */
export type DismissReason = "pointer" | "escape";

export interface DismissableOpenOptions {
  /** Esc 收起时把焦点还给触发器；点击外部时不抢焦点。 */
  readonly returnFocusRef?: RefObject<HTMLElement | null>;
}

/** 弹层打开期间：点击容器外部或按 Escape 时调用 onClose，并告知来源。 */
export function useDismissableOpen(
  containerRef: RefObject<HTMLElement | null>,
  open: boolean,
  onClose: (reason: DismissReason) => void,
  options: DismissableOpenOptions = {},
) {
  const { returnFocusRef } = options;
  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: PointerEvent) {
      if (!containerRef.current?.contains(event.target as Node)) onClose("pointer");
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      onClose("escape");
      returnFocusRef?.current?.focus();
    }
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [containerRef, onClose, open, returnFocusRef]);
}
