/**
 * 场景副本的纯 reducer：全量快照直接替换，增量按 `(actorId, revision)` 单调过滤。
 *
 * 不订阅 IPC、不渲染；`usePetScene` 只负责把桥事件喂进来。
 */
import { applyPetActorDelta, type PetActorDelta, type PetScene } from "@answra/shared";

export interface PetSceneState {
  scene: PetScene;
  /** 每个 actor 已应用过的最大 revision；scene 全量替换时重建。 */
  revisions: Readonly<Record<string, number>>;
}

export type PetSceneEvent =
  | { type: "scene"; scene: PetScene }
  | { type: "actor"; delta: PetActorDelta };

function revisionsOf(scene: PetScene): Readonly<Record<string, number>> {
  return Object.fromEntries(scene.actors.map((actor) => [actor.actorId, actor.revision]));
}

export function initialPetSceneState(scene: PetScene): PetSceneState {
  return { scene, revisions: revisionsOf(scene) };
}

export function reducePetScene(state: PetSceneState, event: PetSceneEvent): PetSceneState {
  if (event.type === "scene") return initialPetSceneState(event.scene);

  const { delta } = event;
  if (delta.view === null) {
    if (!(delta.actorId in state.revisions)) return state;
    const revisions = { ...state.revisions };
    delete revisions[delta.actorId];
    return { scene: applyPetActorDelta(state.scene, delta), revisions };
  }

  const known = state.revisions[delta.actorId];
  if (known !== undefined && delta.view.revision <= known) return state;
  return {
    scene: applyPetActorDelta(state.scene, delta),
    revisions: { ...state.revisions, [delta.actorId]: delta.view.revision },
  };
}
