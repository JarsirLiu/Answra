/** 持久化加载归一化：恢复后的会话没有活动 Turn，未完成内容统一标为 interrupted。 */
import type {
  ContextCompactionStatus,
  ConversationMessage,
  ConversationMessagePart,
  ConversationSnapshot,
} from "@answra/shared";
import { cloneContextCheckpoint } from "../contextCheckpoint";
import type { ContextState, ContextUsageAnchor } from "../contextState";

/** 旧记录可能带 `activeRunId`；恢复时连同活动 Turn 一起丢弃。 */
export type PersistedConversationSnapshot = Omit<
  ConversationSnapshot,
  "activeTurnId" | "activeMessageId" | "lastSeq"
> & {
  activeRunId?: string;
  activeTurnId?: string;
  activeMessageId?: string;
  lastSeq?: number;
};

export function restoreConversationSnapshot(
  persisted: PersistedConversationSnapshot,
): ConversationSnapshot {
  const {
    activeRunId: _activeRunId,
    activeTurnId: _activeTurnId,
    activeMessageId: _activeMessageId,
    lastSeq: _lastSeq,
    ...snapshot
  } = persisted;
  return {
    ...snapshot,
    // durable 游标是运行期状态：恢复后由条目末尾重新 seed，不能沿用旧进程的值。
    lastSeq: 0,
    messages: snapshot.messages.map(restoreMessage),
    ...(snapshot.contextCompaction
      ? { contextCompaction: restoreCompaction(snapshot.contextCompaction) }
      : {}),
  };
}

/** 旧记录可能没有 `coveredMessages`；缺省时锚点不可复用，恢复即丢弃。 */
export type PersistedUsageAnchor = Omit<ContextUsageAnchor, "coveredMessages"> & {
  coveredMessages?: number;
};

export type PersistedContextState = Omit<ContextState, "usageAnchor"> & {
  usageAnchor?: PersistedUsageAnchor;
};

export function restoreContextState(state: PersistedContextState): ContextState {
  const { usageAnchor, ...rest } = state;
  const anchor = reusableUsageAnchor(usageAnchor);
  return {
    ...rest,
    checkpoints: rest.checkpoints.map(cloneContextCheckpoint),
    ...(rest.compaction ? { compaction: restoreCompaction(rest.compaction) } : {}),
    ...(anchor ? { usageAnchor: anchor } : {}),
    ...(rest.usage ? { usage: { ...rest.usage } } : {}),
    ...(rest.pruning ? { pruning: { ...rest.pruning } } : {}),
    ...(rest.prunedToolCallIds ? { prunedToolCallIds: [...rest.prunedToolCallIds] } : {}),
  };
}

function reusableUsageAnchor(
  anchor: PersistedUsageAnchor | undefined,
): ContextUsageAnchor | undefined {
  const coveredMessages = anchor?.coveredMessages;
  if (anchor === undefined || coveredMessages === undefined) return undefined;
  if (!Number.isInteger(coveredMessages) || coveredMessages < 0) return undefined;
  return { ...anchor, coveredMessages };
}

function restoreMessage(message: ConversationMessage): ConversationMessage {
  return {
    ...message,
    images: [...message.images],
    status: message.status === "streaming" ? "interrupted" : message.status,
    ...(message.parts ? { parts: message.parts.map(restorePart) } : {}),
  };
}

function restorePart(part: ConversationMessagePart): ConversationMessagePart {
  if (part.kind === "tool") {
    if (
      part.state === "input-streaming" ||
      part.state === "pending" ||
      part.state === "awaiting-approval" ||
      part.state === "running"
    ) {
      return { ...part, state: "interrupted" };
    }
    return { ...part };
  }
  if (part.state === "started" || part.state === "streaming") {
    return { ...part, state: "interrupted" };
  }
  return { ...part };
}

function restoreCompaction(compaction: ContextCompactionStatus): ContextCompactionStatus {
  return compaction.state === "started" ? { ...compaction, state: "aborted" } : { ...compaction };
}
