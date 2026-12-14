/**
 * 会话活动事实的中立层：谁拥有事实谁发布，桌宠只订阅。
 *
 * 这里只放事实形状与订阅原语，不放领域投影（谁认识 transcript）也不放产品优先级
 * （谁是主 actor）。聊天、答题、面试各自写自己的键，桌宠读取快照后自行派生。
 */
import { useSyncExternalStore } from "react";

/** 一次会话活动的粗粒度投影；优先级由桌宠派生决定，不在这里排序。 */
export interface ConversationActivity {
  pending: boolean;
  thinking: boolean;
  working: boolean;
  replying: boolean;
  waiting: boolean;
  /** 面试麦克风正在采集或启动；与 Turn 无关，所以挂在活动事实里而不是桌宠入参。 */
  listening?: boolean | undefined;
  /** TTS 正在播放；P0 未接入，保留给 P1。 */
  speaking?: boolean | undefined;
  error?: string | undefined;
}

/**
 * 今天的 actor 键等于 botId。办公室阶段由 bot 目录注入，不在 UI 里枚举完整产品名录；
 * 这里的三个键只服务「单桌宠时谁在主位」的既有行为。
 */
export const ACTIVITY_ACTORS = {
  chat: "conversation.general",
  answer: "answer.screenshot",
  interview: "interview.rehearsal",
} as const;

export type ActivitySnapshot = Readonly<Record<string, ConversationActivity>>;

const EMPTY: ActivitySnapshot = Object.freeze({});
const activities = new Map<string, ConversationActivity>();
const listeners = new Set<() => void>();
let snapshot: ActivitySnapshot = EMPTY;

/** 变更时换一个新对象：`useSyncExternalStore` 靠引用相等判断是否重渲染。 */
function commit(): void {
  snapshot = activities.size === 0 ? EMPTY : Object.freeze(Object.fromEntries(activities));
  for (const listener of [...listeners]) listener();
}

function sameActivity(left: ConversationActivity, right: ConversationActivity): boolean {
  return (
    left.pending === right.pending &&
    left.thinking === right.thinking &&
    left.working === right.working &&
    left.replying === right.replying &&
    left.waiting === right.waiting &&
    left.listening === right.listening &&
    left.speaking === right.speaking &&
    left.error === right.error
  );
}

/**
 * 发布或撤销一个 actor 的活动事实。传 `undefined` 表示该 actor 不再有活动
 * （会话关闭、面板卸载）；重复发布相同事实不会通知订阅者。
 */
export function publishActivity(actorId: string, activity: ConversationActivity | undefined): void {
  const current = activities.get(actorId);
  if (activity === undefined) {
    if (current === undefined) return;
    activities.delete(actorId);
    commit();
    return;
  }
  if (current !== undefined && sameActivity(current, activity)) return;
  activities.set(actorId, Object.freeze({ ...activity }));
  commit();
}

export function getActivitySnapshot(): ActivitySnapshot {
  return snapshot;
}

export function subscribeActivity(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 只给测试与会话整体重置用；渲染层不主动清空别人的事实。 */
export function resetActivityFacts(): void {
  if (activities.size === 0) return;
  activities.clear();
  commit();
}

/** 订阅所有 actor 的活动快照；返回值引用稳定，未变化时不触发渲染。 */
export function useActivityFacts(): ActivitySnapshot {
  return useSyncExternalStore(subscribeActivity, getActivitySnapshot, getActivitySnapshot);
}
