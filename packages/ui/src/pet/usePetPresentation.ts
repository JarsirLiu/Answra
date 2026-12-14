import type { PetState } from "@answra/shared";
import { useEffect, useRef, useState } from "react";
import { PET_ACTIVE_STATES } from "./petView";

/** 普通状态的最短停留时间，避免“思考→读文件→思考”让宠物抽动。 */
export const PET_MIN_DWELL_MS = 350;
/** 完成状态的展示时长。 */
export const PET_DONE_HOLD_MS = 1600;
/** 连接断开与失败必须立刻可见，不等待停留时间。 */
const URGENT_STATES: ReadonlySet<PetState> = new Set<PetState>(["offline", "error"]);

export type PetTransitionPlan =
  | { kind: "keep" }
  | { kind: "apply"; state: PetState }
  | { kind: "wait"; state: PetState; delayMs: number };

/**
 * 纯状态迁移决策：由 hook 执行定时器，便于单测覆盖优先级与最短停留。
 * `display === "done"` 且派生值仍为 idle 时由完成定时器收口，这里保持不动。
 */
export function planPetTransition(
  display: PetState,
  derived: PetState,
  elapsedMs: number,
): PetTransitionPlan {
  if (derived === display) return { kind: "keep" };
  if (display === "done" && derived === "idle") return { kind: "keep" };
  if (derived === "idle") {
    return { kind: "apply", state: PET_ACTIVE_STATES.has(display) ? "done" : "idle" };
  }
  if (URGENT_STATES.has(derived)) return { kind: "apply", state: derived };
  if (PET_ACTIVE_STATES.has(display) && PET_MIN_DWELL_MS > elapsedMs) {
    return { kind: "wait", state: derived, delayMs: PET_MIN_DWELL_MS - elapsedMs };
  }
  return { kind: "apply", state: derived };
}

/** 把派生状态收口成可展示状态：最短停留 + 完成态短暂保留。 */
export function usePetPresentation(derived: PetState): PetState {
  const [display, setDisplay] = useState<PetState>("idle");
  const displayAtRef = useRef(0);
  const doneTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const plan = planPetTransition(display, derived, Date.now() - displayAtRef.current);
    if (plan.kind === "keep") return;

    if (plan.kind === "wait") {
      const timer = setTimeout(() => {
        setDisplay(plan.state);
        displayAtRef.current = Date.now();
      }, plan.delayMs);
      return () => clearTimeout(timer);
    }

    if (doneTimerRef.current !== undefined) {
      clearTimeout(doneTimerRef.current);
      doneTimerRef.current = undefined;
    }
    setDisplay(plan.state);
    displayAtRef.current = Date.now();
    if (plan.state === "done") {
      doneTimerRef.current = setTimeout(() => {
        doneTimerRef.current = undefined;
        setDisplay((current) => (current === "done" ? "idle" : current));
        displayAtRef.current = Date.now();
      }, PET_DONE_HOLD_MS);
    }
  }, [derived, display]);

  useEffect(
    () => () => {
      if (doneTimerRef.current !== undefined) clearTimeout(doneTimerRef.current);
    },
    [],
  );

  return display;
}
