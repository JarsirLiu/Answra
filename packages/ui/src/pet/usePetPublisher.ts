import type { DesktopBridge, PetActorReport } from "@answra/shared";
import { useEffect, useRef } from "react";

export interface PetPublisherOptions {
  /** 开关关闭时不上报，也不创建窗口。 */
  enabled: boolean;
  /** 由组合根 join 好的工位列表；发布器不聚合、不选主。 */
  reports: readonly PetActorReport[];
  /** 主 actor 选择结果；变化时同步给 main。 */
  primaryActorId: string;
}

function signature(report: PetActorReport): string {
  return [
    report.mode,
    report.label,
    report.state,
    report.conversationId ?? "",
    report.summary ?? "",
  ].join("\u0000");
}

/**
 * 主窗口 renderer 是工位事实的唯一上报处；这里只做差分：
 * 形状未变的 report 不重发，消失的工位显式 `Release`。
 */
export function usePetPublisher(
  bridge: DesktopBridge | undefined,
  options: PetPublisherOptions,
): void {
  const publishedRef = useRef(new Map<string, string>());

  useEffect(() => {
    if (!options.enabled) return;
    const published = publishedRef.current;
    const next = new Map<string, string>();
    for (const report of options.reports) {
      const nextSignature = signature(report);
      next.set(report.actorId, nextSignature);
      if (published.get(report.actorId) === nextSignature) continue;
      bridge?.reportPetActor?.(report);
    }
    for (const actorId of published.keys()) {
      if (next.has(actorId)) continue;
      bridge?.releasePetActor?.({ actorId });
    }
    publishedRef.current = next;
  }, [bridge, options.enabled, options.reports]);

  useEffect(() => {
    if (!options.enabled || options.primaryActorId.length === 0) return;
    bridge?.setPetSceneIntent?.({ primaryActorId: options.primaryActorId });
  }, [bridge, options.enabled, options.primaryActorId]);
}
