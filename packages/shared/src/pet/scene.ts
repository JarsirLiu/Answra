/**
 * 场景装配的纯函数：注册表视图 + 布局 + 主 actor → `PetScene`。
 *
 * main 用它生成场景，pet 渲染器用同一个 `applyPetActorDelta` 应用增量，保证两侧的
 * 排序与主 actor 回落完全一致。
 */
import type { PetActorDelta, PetActorView, PetLayout, PetMode, PetScene } from "../channels/pet";

const MODE_ORDER: Record<PetMode, number> = {
  conversation: 0,
  exam: 1,
  interview: 2,
};

export interface PetSceneOptions {
  layout: PetLayout;
  primaryActorId: string;
}

export function buildPetScene(actors: readonly PetActorView[], options: PetSceneOptions): PetScene {
  const sorted = [...actors].sort(
    (left, right) =>
      MODE_ORDER[left.mode] - MODE_ORDER[right.mode] || left.actorId.localeCompare(right.actorId),
  );
  const primary = sorted.some((actor) => actor.actorId === options.primaryActorId)
    ? options.primaryActorId
    : (sorted[0]?.actorId ?? "");
  return { layout: options.layout, primaryActorId: primary, actors: sorted };
}

/** 把增量应用到场景；排序与主 actor 回落与全量快照保持一致。 */
export function applyPetActorDelta(scene: PetScene, delta: PetActorDelta): PetScene {
  const actors = scene.actors.filter((actor) => actor.actorId !== delta.actorId);
  if (delta.view !== null) actors.push(delta.view);
  return buildPetScene(actors, {
    layout: scene.layout,
    primaryActorId: scene.primaryActorId,
  });
}
