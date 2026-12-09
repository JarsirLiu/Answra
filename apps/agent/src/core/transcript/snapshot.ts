/**
 * 快照的压缩边界只从条目派生。
 *
 * `ConversationStore.snapshotOf` 不再投影任何旁路检查点；这里统一用
 * `ContextTranscript.boundaries` 叠加，保证运行时推送与领域快照走同一入口。
 */
import type { ConversationSnapshot } from "@answra/shared";
import type { ContextTranscript } from "./contextTranscript";
import type { ConversationStore } from "./store";

/**
 * 把条目派生的边界叠加到已有快照。
 *
 * 没有边界时保持快照原样，不写入 `contextCompactionBoundaries: []`：下游以 `undefined`
 * 表示「该快照未携带边界」，空数组会被误当作另一种状态。
 */
export function withCompactionBoundaries(
  snapshot: ConversationSnapshot,
  boundaries: Awaited<ReturnType<ContextTranscript["boundaries"]>>,
): ConversationSnapshot {
  if (boundaries.length === 0) return snapshot;
  return { ...snapshot, contextCompactionBoundaries: boundaries };
}

/** 读取权威快照并补上条目派生的压缩边界；应用层与运行时推送共用这一处。 */
export async function loadSnapshotWithBoundaries(
  store: Pick<ConversationStore, "load">,
  transcript: ContextTranscript,
  conversationId: string,
): Promise<ConversationSnapshot> {
  const snapshot = await store.load(conversationId);
  return withCompactionBoundaries(snapshot, await transcript.boundaries(conversationId));
}
