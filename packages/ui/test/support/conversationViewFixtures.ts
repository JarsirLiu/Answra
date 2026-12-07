/**
 * `conversationView` 投影测试的共享构造器。
 *
 * 只构造帧与条目，不做断言、不读全局状态；三个投影入口的测试共用，
 * 避免每个文件各自复制一份 seq / 时间戳 / 状态拼装逻辑。
 */
import type {
  AgentLiveOnlyEvent,
  LiveFrame,
  SessionFrame,
  SessionItem,
} from "@answra/shared/schema";
import { SESSION_FRAME_SCHEMA_VERSION } from "@answra/shared/schema";
import type { ConversationView } from "../../src/app/conversationView";

export const CONVERSATION = "active-interview-conversation";
export const AT = "2026-11-07T00:00:00.000Z";

export type ItemDraft = Omit<SessionItem, "seq">;

export function frame(
  seq: number,
  item: ItemDraft,
  ids: { turnId?: string; messageId?: string } = {},
): SessionFrame {
  return {
    schemaVersion: SESSION_FRAME_SCHEMA_VERSION,
    sessionId: CONVERSATION,
    seq,
    eventId: `${CONVERSATION}:${seq}`,
    occurredAt: AT,
    producerId: "test",
    ...(ids.turnId === undefined ? {} : { turnId: ids.turnId }),
    ...(ids.messageId === undefined ? {} : { messageId: ids.messageId }),
    event: { type: "session-item", item: { ...item, seq } },
  };
}

/** live 增量没有序号，只影响瞬时观感；条目到达后覆盖。 */
export function live(event: AgentLiveOnlyEvent, messageId = "run-1"): LiveFrame {
  return { sessionId: CONVERSATION, messageId, event };
}

export function textItem(text: string, partId = "text-1"): ItemDraft {
  return {
    itemId: partId,
    status: "complete",
    createdAt: AT,
    turnId: "turn-1",
    messageId: "run-1",
    payload: { kind: "text", text },
  };
}

export function toolCallItem(toolCallId = "tool-1"): ItemDraft {
  return {
    itemId: toolCallId,
    status: "complete",
    createdAt: AT,
    turnId: "turn-1",
    messageId: "run-1",
    payload: { kind: "tool-call", toolCallId, toolName: "Read", input: { path: "a.ts" } },
  };
}

export function toolResultItem(
  toolCallId = "tool-1",
  outcome: "output" | "error" | "denied" = "output",
): ItemDraft {
  return {
    itemId: `${toolCallId}:result`,
    status: "complete",
    createdAt: AT,
    turnId: "turn-1",
    messageId: "run-1",
    payload: {
      kind: "tool-result",
      toolCallId,
      outcome,
      ...(outcome === "output" ? { output: "content" } : { errorText: "tool failed" }),
    },
  };
}

export function turnEndItem(
  status: "complete" | "interrupted" | "failed",
  extra: { errorText?: string } = {},
): ItemDraft {
  return {
    itemId: "turn-1:end",
    status,
    createdAt: AT,
    turnId: "turn-1",
    payload: {
      kind: "turn-end",
      stepCount: 1,
      toolCalls: 0,
      ...(status === "interrupted"
        ? { interruption: { reason: "cancelled" as const, at: AT } }
        : {}),
      ...(extra.errorText === undefined ? {} : { errorText: extra.errorText }),
    },
  };
}

export function streamingView(): ConversationView {
  return {
    lastSeq: 1,
    activeTurnId: "turn-1",
    activeMessageId: "run-1",
    messages: [{ id: "run-1", role: "assistant", text: "", images: [], status: "streaming" }],
  };
}
