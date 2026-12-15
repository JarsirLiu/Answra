/**
 * 办公室视图的分区投影：把 main 推来的 actor 按 PetMode 分进固定办公区。
 * 纯函数，不认识会话内容；空办公区也保留，不伪造 bot。
 */
import type { PetActorView, PetMode } from "@answra/shared";
import { MODES } from "../../model";

export interface OfficeZoneView {
  mode: PetMode;
  label: string;
  actors: readonly PetActorView[];
}

const ZONE_SUFFIX = "办公区";

export function groupOfficeZones(actors: readonly PetActorView[]): readonly OfficeZoneView[] {
  return MODES.map((mode) => ({
    mode: mode.id,
    label: `${mode.label}${ZONE_SUFFIX}`,
    actors: actors.filter((actor) => actor.mode === mode.id),
  }));
}
