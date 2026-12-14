import type { DesktopBridge } from "@answra/shared";
import { useEffect, useState } from "react";

const EMPTY: Readonly<Record<string, string>> = Object.freeze({});

/**
 * bot 目录的显示名缓存：`BotSummary` 是身份的唯一来源，桌宠域不抄一份名录。
 * 接口不可用或列表失败时保持空表，report 会回落到模式文案。
 */
export function useBotDirectory(
  bridge: DesktopBridge | undefined,
): Readonly<Record<string, string>> {
  const [labels, setLabels] = useState<Readonly<Record<string, string>>>(EMPTY);

  useEffect(() => {
    const list = bridge?.listBots;
    if (!list) {
      setLabels(EMPTY);
      return;
    }
    let cancelled = false;
    void list()
      .then((bots) => {
        if (cancelled) return;
        setLabels(Object.freeze(Object.fromEntries(bots.map((bot) => [bot.id, bot.name]))));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [bridge]);

  return labels;
}
