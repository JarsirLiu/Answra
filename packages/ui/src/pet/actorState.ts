/**
 * 多工位的主 actor 选择规则（产品判断），只在 renderer 实现。
 *
 * 规则顺序：当前模式里有活动的工位 → 最近活跃工位 → 当前模式的默认工位 →
 * 当前模式的第一个工位 → 任意一个工位。返回值必须是已存在的 actorId；没有工位时
 * 返回空串，由渲染器退回 idle 占位。
 */
import type { PetActorReport, PetMode } from "@answra/shared";

export interface PrimaryActorOptions {
  /** 用户当前所在的模式；办公区分组与主 actor 都优先它。 */
  mode: PetMode;
  /** 当前模式的默认工位，保证关掉面板后仍有一个稳定主 actor。 */
  defaultActorId: string;
  /** 上一次有活动的主 actor，用于模式切换后保持空间记忆。 */
  lastActiveActorId?: string | undefined;
}

function isActive(report: PetActorReport): boolean {
  return report.state !== "idle" && report.state !== "offline";
}

export function selectPrimaryActor(
  reports: readonly PetActorReport[],
  options: PrimaryActorOptions,
): string {
  const inMode = reports.filter((report) => report.mode === options.mode);
  const activeInMode = inMode.find(isActive);
  if (activeInMode) return activeInMode.actorId;

  const lastActive = options.lastActiveActorId
    ? reports.find(
        (report) =>
          report.actorId === options.lastActiveActorId &&
          (report.mode === options.mode || isActive(report)),
      )
    : undefined;
  if (lastActive) return lastActive.actorId;

  const defaultInMode = inMode.find((report) => report.actorId === options.defaultActorId);
  if (defaultInMode) return defaultInMode.actorId;
  return inMode[0]?.actorId ?? reports[0]?.actorId ?? "";
}
