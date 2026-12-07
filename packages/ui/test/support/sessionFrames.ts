/**
 * 会话帧夹具：构造 durable 条目帧与 live 增量，并维护测试内的发布通道。
 *
 * 只做「帧从哪来、发到哪」；把流式增量折叠成条目属于 `conversationStream`，
 * 桥接对象属于 `conversationBridge`。所有文件都经 `floatingBarHarness` 统一导出。
 */
import type { ConversationSnapshot } from "@answra/shared";
import type {
  AgentLiveOnlyEvent,
  AgentStreamEvent,
  LiveFrame,
  SessionFrame,
  SessionItem,
} from "@answra/shared/schema";
import { SESSION_FRAME_SCHEMA_VERSION } from "@answra/shared/schema";
import type { UIMessageChunk } from "ai";
import { vi } from "vitest";

export const conversationId = "active-exam-conversation";

export type ConversationEmitter = (event: { runId: string; chunk: UIMessageChunk }) => void;

export const conversationState: {
  emit: ConversationEmitter | undefined;
  emittedConversationId: string;
} = {
  emit: undefined,
  emittedConversationId: conversationId,
};

/** Answer 与常驻会话共用同一条 durable 帧通道。 */
export const sessionFrameListeners = new Set<(frame: SessionFrame) => void>();
export const liveFrameListeners = new Set<(frame: LiveFrame) => void>();

export function publishSessionFrame(frame: SessionFrame) {
  for (const listener of sessionFrameListeners) listener(frame);
}

export function publishLiveFrame(frame: LiveFrame) {
  for (const listener of liveFrameListeners) listener(frame);
}

/** 构造测试用条目帧；seq 由调用方决定，便于断言缺口与重放。 */
export function testItemFrame(
  seq: number,
  item: Omit<SessionItem, "seq">,
  ids: { sessionId?: string; turnId?: string; messageId?: string } = {},
): SessionFrame {
  const sessionId = ids.sessionId ?? conversationState.emittedConversationId;
  return {
    schemaVersion: SESSION_FRAME_SCHEMA_VERSION,
    sessionId,
    seq,
    eventId: `${sessionId}:${seq}`,
    occurredAt: "2026-11-07T00:00:00.000Z",
    producerId: "test",
    ...(ids.turnId === undefined ? {} : { turnId: ids.turnId }),
    ...(ids.messageId === undefined ? {} : { messageId: ids.messageId }),
    event: { type: "session-item", item: { ...item, seq } },
  };
}

export function testLiveFrame(
  event: AgentLiveOnlyEvent,
  messageId = "run-1",
  sessionId = conversationState.emittedConversationId,
): LiveFrame {
  return { sessionId, messageId, event };
}

export function resetFloatingBarTestState() {
  localStorage.clear();
  vi.clearAllMocks();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.stealth;
  conversationState.emit = undefined;
  conversationState.emittedConversationId = conversationId;
  sessionFrameListeners.clear();
  liveFrameListeners.clear();
}

export function emptySnapshot(id = conversationId): ConversationSnapshot {
  return { conversationId: id, lastSeq: 0, messages: [] };
}

/** live-only 事件不进 durable 历史：它们只改变瞬时观感，由条目或快照兜底。 */
export function isLiveOnly(event: AgentStreamEvent): event is AgentLiveOnlyEvent {
  return (
    event.type === "text-delta" ||
    event.type === "reasoning-delta" ||
    event.type === "tool-input-delta" ||
    event.type === "tool-output-delta" ||
    event.type === "retry" ||
    event.type === "error"
  );
}
