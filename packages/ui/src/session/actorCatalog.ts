/**
 * 工位占用声明：谁开着、开着哪个会话。
 *
 * 与 `activityFacts`（正在做什么）同为中立事实层，但两者变化频率不同：占用只在
 * 会话切换或领域卸载时变，活动每次 Turn/工具状态都可能变。领域自己声明，桌宠不读。
 */
import type { PetMode } from "@answra/shared";
import { useSyncExternalStore } from "react";

/** bot id 是领域身份，只在这里定义一次；活动层不再持有产品名录。 */
export const ACTOR_IDS = {
  chat: "conversation.general",
  answer: "answer.screenshot",
  interview: "interview.rehearsal",
  intake: "interview.intake",
} as const;

/** 桌宠永远要有主 actor：没有活动会话时用当前模式的默认工位兜底。 */
export const DEFAULT_ACTOR_BY_MODE: Record<PetMode, string> = {
  conversation: ACTOR_IDS.chat,
  exam: ACTOR_IDS.answer,
  interview: ACTOR_IDS.interview,
};

export interface ActorDeclaration {
  actorId: string;
  mode: PetMode;
  /** 缺省表示工位在生产、但当前没有会话。 */
  conversationId?: string;
}

export type ActorSnapshot = Readonly<Record<string, ActorDeclaration>>;

const EMPTY: ActorSnapshot = Object.freeze({});
const actors = new Map<string, ActorDeclaration>();
const listeners = new Set<() => void>();
let snapshot: ActorSnapshot = EMPTY;

function sameDeclaration(left: ActorDeclaration, right: ActorDeclaration): boolean {
  return (
    left.actorId === right.actorId &&
    left.mode === right.mode &&
    left.conversationId === right.conversationId
  );
}

function commit(): void {
  snapshot = actors.size === 0 ? EMPTY : Object.freeze(Object.fromEntries(actors));
  for (const listener of [...listeners]) listener();
}

/** 声明或更新一个工位；重复声明同一形状不会通知订阅者。 */
export function declareActor(declaration: ActorDeclaration): void {
  const current = actors.get(declaration.actorId);
  if (current !== undefined && sameDeclaration(current, declaration)) return;
  actors.set(declaration.actorId, Object.freeze({ ...declaration }));
  commit();
}

/** 领域卸载时下线工位；与 `publishActivity(..., undefined)` 分开，避免误删占用。 */
export function withdrawActor(actorId: string): void {
  if (!actors.delete(actorId)) return;
  commit();
}

export function getActorSnapshot(): ActorSnapshot {
  return snapshot;
}

export function subscribeActors(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 只给测试与会话整体重置用。 */
export function resetActorCatalog(): void {
  if (actors.size === 0) return;
  actors.clear();
  commit();
}

export function useActorCatalog(): ActorSnapshot {
  return useSyncExternalStore(subscribeActors, getActorSnapshot, getActorSnapshot);
}
