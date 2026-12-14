import type { DesktopBridge } from "@answra/shared";
import { useCallback, useEffect, useState } from "react";

/** 桌宠开关的唯一渲染层入口；开关事实由主进程持久化并广播。 */
export function usePetController(bridge: DesktopBridge | undefined) {
  const [enabled, setEnabled] = useState(false);
  const available = Boolean(bridge?.getPetSettings && bridge?.setPetEnabled);

  useEffect(() => {
    const getSettings = bridge?.getPetSettings;
    if (!getSettings) {
      setEnabled(false);
      return;
    }
    let cancelled = false;
    void getSettings()
      .then((settings) => {
        if (!cancelled) setEnabled(settings.enabled);
      })
      .catch(() => undefined);
    const unsubscribe = bridge?.onPetSettings?.((settings) => {
      if (!cancelled) setEnabled(settings.enabled);
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [bridge]);

  const setPetEnabled = useCallback(
    (next: boolean) => {
      const apply = bridge?.setPetEnabled;
      if (!apply) return;
      void apply(next)
        .then((settings) => setEnabled(settings.enabled))
        .catch(() => undefined);
    },
    [bridge],
  );

  return { available, enabled, setEnabled: setPetEnabled };
}
