/**
 * 桌宠状态的唯一优先级来源。
 *
 * renderer 的 `derivePetState` 与主进程的按工位聚合都必须调用这里，避免两边各写
 * 一张 if/rank 表后漂移。数值只表达“谁压过谁”，不表达动画或文案。
 */
import type { PetState } from "../channels/pet";

/** 数值越大越优先；`offline` 最高（连接断开覆盖一切），`idle` 最低。 */
export const PET_STATE_PRIORITY: Record<PetState, number> = {
  offline: 9,
  error: 8,
  listening: 7,
  working: 6,
  thinking: 5,
  replying: 4,
  waiting: 3,
  speaking: 2,
  done: 1,
  idle: 0,
};

/**
 * 从一组状态里取优先级最高的一个。空集合回落 `idle`：工位存在但没有会话时，
 * 桌宠必须仍然是“待机”，不能消失。
 */
export function dominantPetState(states: readonly PetState[]): PetState {
  let best: PetState = "idle";
  let bestRank = -1;
  for (const state of states) {
    const rank = PET_STATE_PRIORITY[state];
    if (rank > bestRank) {
      best = state;
      bestRank = rank;
    }
  }
  return best;
}
