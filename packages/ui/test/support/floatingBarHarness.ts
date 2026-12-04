import type { ConversationMessage, ConversationSnapshot } from "@answra/shared";
import {
  ActiveInterviewAssistConversationId,
  ActiveInterviewConversationId,
  ActiveInterviewIntakeConversationId,
} from "@answra/shared";
import type {
  AgentLiveOnlyEvent,
  AgentStreamEvent,
  LiveFrame,
  SessionFrame,
  SessionItem,
} from "@answra/shared/schema";
import { SESSION_FRAME_SCHEMA_VERSION } from "@answra/shared/schema";
import { fireEvent, screen } from "@testing-library/react";
import type { UIMessageChunk } from "ai";
import { vi } from "vitest";

export const conversationId = "active-exam-conversation";

type ConversationEmitter = (event: { runId: string; chunk: UIMessageChunk }) => void;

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

function toStream(chunk: UIMessageChunk): AgentStreamEvent | undefined {
  switch (chunk.type) {
    case "start":
      return { type: "start" };
    case "text-start":
      return { type: "text-start", partId: chunk.id };
    case "text-end":
      return { type: "text-end", partId: chunk.id };
    case "text-delta":
      return { type: "text-delta", partId: chunk.id, delta: chunk.delta };
    case "reasoning-start":
      return { type: "reasoning-start", partId: chunk.id };
    case "reasoning-end":
      return { type: "reasoning-end", partId: chunk.id };
    case "reasoning-delta":
      return { type: "reasoning-delta", partId: chunk.id, delta: chunk.delta };
    case "tool-input-start":
      return {
        type: "tool-input-start",
        toolCallId: chunk.toolCallId,
        toolName: chunk.toolName,
        ...(chunk.title === undefined ? {} : { title: chunk.title }),
      };
    case "tool-input-delta":
      return {
        type: "tool-input-delta",
        toolCallId: chunk.toolCallId,
        delta: chunk.inputTextDelta,
      };
    case "tool-input-available":
      return {
        type: "tool-call",
        toolCallId: chunk.toolCallId,
        toolName: chunk.toolName,
        input: chunk.input,
      };
    case "tool-output-available":
      return { type: "tool-result", toolCallId: chunk.toolCallId, output: chunk.output };
    case "tool-input-error":
    case "tool-output-error":
      return {
        type: "tool-error",
        toolCallId: chunk.toolCallId,
        errorText: chunk.errorText,
      };
    case "source-url":
      return {
        type: "source-url",
        sourceId: chunk.sourceId,
        url: chunk.url,
        ...(chunk.title === undefined ? {} : { title: chunk.title }),
      };
    case "source-document":
      return {
        type: "source-document",
        sourceId: chunk.sourceId,
        mediaType: chunk.mediaType,
        title: chunk.title,
      };
    case "error":
      return { type: "error", errorText: chunk.errorText };
    default:
      return undefined;
  }
}

export function createConversationBridge(seed: readonly ConversationSnapshot[] = []) {
  const snapshots = new Map<string, ConversationSnapshot>(
    seed.map((snapshot) => [snapshot.conversationId, snapshot]),
  );
  const frameLog = new Map<string, SessionFrame[]>();
  const snapshotFor = (id: string) => snapshots.get(id) ?? emptySnapshot(id);
  const saveSnapshot = (snapshot: ConversationSnapshot) => {
    snapshots.set(snapshot.conversationId, snapshot);
    return snapshot;
  };
  let scopeId = "";
  const messages: ConversationMessage[] = [];
  const textByPart = new Map<string, string>();
  const reasoningByPart = new Map<string, string>();
  const toolCallCounts = new Map<string, number>();
  const errorByRun = new Map<string, string>();
  const FRAME_AT = "2026-11-07T00:00:00.000Z";
  const turnIdFor = (runId: string) => (runId === "run-1" ? "turn-1" : `turn-${runId}`);
  /** 条目按会话游标追加；live 增量不进历史，允许丢失。 */
  const publishItem = (id: string, item: Omit<SessionItem, "seq">, runId: string) => {
    const log = frameLog.get(id) ?? [];
    const seq = (log.at(-1)?.seq ?? snapshotFor(id).lastSeq) + 1;
    const frame = testItemFrame(seq, item, {
      sessionId: id,
      turnId: turnIdFor(runId),
      messageId: item.messageId ?? runId,
    });
    log.push(frame);
    frameLog.set(id, log);
    const turnId = turnIdFor(runId);
    saveSnapshot({
      ...snapshotFor(id),
      lastSeq: seq,
      ...(item.payload.kind === "turn-end"
        ? { activeTurnId: undefined, activeMessageId: undefined }
        : { activeTurnId: turnId, activeMessageId: item.messageId ?? runId }),
    });
    publishSessionFrame(frame);
  };
  const publishLive = (id: string, runId: string, event: AgentStreamEvent) => {
    if (!isLiveOnly(event)) return;
    publishLiveFrame({ sessionId: id, messageId: runId, event });
  };
  conversationState.emit = ({ runId, chunk }) => {
    const id = conversationState.emittedConversationId;
    if (scopeId !== id) {
      scopeId = id;
      messages.length = 0;
      textByPart.clear();
      reasoningByPart.clear();
      toolCallCounts.clear();
    }
    const turnId = turnIdFor(runId);
    const stream = toStream(chunk);
    if (stream) {
      const partKey = (partId: string) => `${runId}:${partId}`;
      switch (stream.type) {
        case "text-start":
          textByPart.set(partKey(stream.partId), "");
          break;
        case "text-delta": {
          const key = partKey(stream.partId);
          textByPart.set(key, (textByPart.get(key) ?? "") + stream.delta);
          publishLive(id, runId, stream);
          const assistant = messages.find((message) => message.id === runId);
          if (assistant) assistant.text += stream.delta;
          else
            messages.push({
              id: runId,
              role: "assistant",
              text: stream.delta,
              images: [],
              status: "streaming",
            });
          const snapshot = snapshotFor(id);
          const assistantText =
            messages.find((message) => message.id === runId)?.text ?? stream.delta;
          saveSnapshot({
            ...snapshot,
            messages: snapshot.messages.map((message) =>
              message.id === runId ? { ...message, text: assistantText } : message,
            ),
          });
          break;
        }
        case "text-end":
          publishItem(
            id,
            {
              itemId: stream.partId,
              status: "complete",
              createdAt: FRAME_AT,
              turnId,
              messageId: runId,
              payload: {
                kind: "text",
                text: textByPart.get(partKey(stream.partId)) ?? "",
              },
            },
            runId,
          );
          break;
        case "reasoning-start":
          reasoningByPart.set(partKey(stream.partId), "");
          break;
        case "reasoning-delta": {
          const key = partKey(stream.partId);
          reasoningByPart.set(key, (reasoningByPart.get(key) ?? "") + stream.delta);
          publishLive(id, runId, stream);
          break;
        }
        case "reasoning-end":
          publishItem(
            id,
            {
              itemId: stream.partId,
              status: "complete",
              createdAt: FRAME_AT,
              turnId,
              messageId: runId,
              payload: {
                kind: "reasoning",
                text: reasoningByPart.get(partKey(stream.partId)) ?? "",
              },
            },
            runId,
          );
          break;
        case "tool-call":
          toolCallCounts.set(turnId, (toolCallCounts.get(turnId) ?? 0) + 1);
          publishItem(
            id,
            {
              itemId: stream.toolCallId,
              status: "complete",
              createdAt: FRAME_AT,
              turnId,
              messageId: runId,
              payload: {
                kind: "tool-call",
                toolCallId: stream.toolCallId,
                toolName: stream.toolName,
                input: stream.input,
              },
            },
            runId,
          );
          break;
        case "tool-result":
          publishItem(
            id,
            {
              itemId: `${stream.toolCallId}:result`,
              status: "complete",
              createdAt: FRAME_AT,
              turnId,
              messageId: runId,
              payload: {
                kind: "tool-result",
                toolCallId: stream.toolCallId,
                outcome: "output",
                output: stream.output,
              },
            },
            runId,
          );
          break;
        case "tool-error":
          publishItem(
            id,
            {
              itemId: `${stream.toolCallId}:result`,
              status: "complete",
              createdAt: FRAME_AT,
              turnId,
              messageId: runId,
              payload: {
                kind: "tool-result",
                toolCallId: stream.toolCallId,
                outcome: "error",
                errorText: stream.errorText,
              },
            },
            runId,
          );
          break;
        case "retry":
        case "error":
        case "tool-input-delta":
        case "tool-output-delta":
          if (stream.type === "error") errorByRun.set(runId, stream.errorText);
          publishLive(id, runId, stream);
          break;
        default:
          break;
      }
    }
    if (chunk.type === "finish" || chunk.type === "abort") {
      if (!messages.some((message) => message.id === runId)) {
        messages.push({
          id: runId,
          role: "assistant",
          text: "",
          images: [],
          status: "complete",
        });
      }
      const aborted = chunk.type === "abort";
      // 生产侧把流式错误写进 `turn-end`：只有它能作为 durable 归因，live 提示可丢。
      const errorText = errorByRun.get(runId);
      errorByRun.delete(runId);
      const status = aborted ? "interrupted" : errorText === undefined ? "complete" : "failed";
      publishItem(
        id,
        {
          itemId: `${turnId}:end`,
          status,
          createdAt: FRAME_AT,
          turnId,
          payload: {
            kind: "turn-end",
            stepCount: 0,
            toolCalls: toolCallCounts.get(turnId) ?? 0,
            ...(aborted ? { interruption: { reason: "cancelled" as const, at: FRAME_AT } } : {}),
            ...(errorText === undefined ? {} : { errorText }),
          },
        },
        runId,
      );
      const snapshot = snapshotFor(id);
      saveSnapshot({
        ...snapshot,
        activeTurnId: undefined,
        activeMessageId: undefined,
        messages: snapshot.messages.map((message) =>
          message.id === runId
            ? {
                ...message,
                status: aborted ? "interrupted" : errorText === undefined ? "complete" : "failed",
              }
            : message,
        ),
      });
    }
  };
  return {
    close: vi.fn(),
    fitContent: vi.fn(),
    getConversationSnapshot: vi.fn().mockImplementation(async (id: string) => snapshotFor(id)),
    readSessionFrames: vi
      .fn()
      .mockImplementation(async (id: string, afterSeq: number) =>
        (frameLog.get(id) ?? []).filter((frame) => frame.seq > afterSeq),
      ),
    createConversation: vi
      .fn()
      .mockImplementation(async (id: string) => saveSnapshot(snapshotFor(id))),
    clearConversationMessages: vi.fn().mockImplementation(async (id: string) => {
      // worker 清空会话时条目也一并清空：帧序号从 1 重新开始，客户端游标也归零。
      frameLog.delete(id);
      return saveSnapshot(emptySnapshot(id));
    }),
    sendConversationMessage: vi
      .fn()
      .mockImplementation(
        async (command: {
          conversationId: string;
          operation?: string;
          request?: { text?: string; images?: Array<{ name: string; dataUrl: string }> };
        }) => {
          conversationState.emittedConversationId = command.conversationId;
          // 发送只返回 transcript 快照；后续输出分别走 durable/live 帧与 Answer envelope。
          if (command.operation && command.request) {
            const userMessage: ConversationMessage = {
              id: `user-${command.conversationId.slice(-8)}`,
              role: "user",
              text: command.request.text ?? "",
              images: command.request.images ?? [],
              status: "complete",
            };
            const assistantMessage: ConversationMessage = {
              id: "run-1",
              role: "assistant",
              text: "",
              images: [],
              status: "streaming",
            };
            const snapshot = saveSnapshot({
              conversationId: command.conversationId,
              lastSeq: 1,
              messages: [userMessage, assistantMessage],
              activeTurnId: "turn-1",
              activeMessageId: "run-1",
            });
            if (command.operation === "answer.send") return { turnId: "turn-1", snapshot };
            return {
              queueId: "turn-1",
              status: "started" as const,
              position: 0 as const,
              turnId: "turn-1",
              snapshot,
            };
          }
          if (command.operation === "answer.send")
            return { turnId: "turn-1", snapshot: emptySnapshot(command.conversationId) };
          return {
            queueId: "turn-1",
            status: "started" as const,
            position: 0 as const,
            turnId: "turn-1",
            snapshot: emptySnapshot(command.conversationId),
          };
        },
      ),
    getInterviewRehearsalSnapshot: vi.fn(async () => snapshotFor(ActiveInterviewConversationId)),
    // 打开只读取已有事实：新会话是空的，开场由 beginInterviewRehearsal 显式触发。
    openInterviewRehearsal: vi.fn(async () => ({
      snapshot: snapshotFor(ActiveInterviewConversationId),
    })),
    beginInterviewRehearsal: vi.fn(async (conversationId: string) => {
      const prior = snapshotFor(conversationId);
      if (prior.messages.length > 0) return { snapshot: prior };
      const snapshot = saveSnapshot({
        conversationId,
        lastSeq: 0,
        messages: [
          {
            id: "rehearsal-opening",
            role: "assistant",
            text: "我们先从自我介绍开始，请讲讲你最近负责的项目。",
            images: [],
            status: "complete",
          },
        ],
      });
      return { turnId: "turn-1", snapshot };
    }),
    getInterviewAssistSnapshot: vi.fn(async () => snapshotFor(ActiveInterviewAssistConversationId)),
    // 辅助不自动开场：进入只返回当前会话，空会话保持空。
    openInterviewAssist: vi.fn(async () => ({
      snapshot: snapshotFor(ActiveInterviewAssistConversationId),
    })),
    sendInterviewAssistMessage: vi.fn(async (text: string) => {
      const prior = snapshotFor(ActiveInterviewAssistConversationId);
      const snapshot = saveSnapshot({
        ...prior,
        messages: [
          ...prior.messages,
          {
            id: `user-${prior.messages.length + 1}`,
            role: "user",
            text,
            images: [],
            status: "complete",
          },
        ],
      });
      return { turnId: "turn-1", snapshot };
    }),
    sendInterviewMessage: vi.fn(async (id: string, text: string) => {
      const prior = snapshotFor(id);
      const snapshot = saveSnapshot({
        ...prior,
        messages: [
          ...prior.messages,
          {
            id: `user-${prior.messages.length + 1}`,
            role: "user",
            text,
            images: [],
            status: "complete",
          },
        ],
      });
      return { turnId: "turn-1", snapshot };
    }),
    openInterviewIntake: vi.fn(async () => {
      const snapshot = saveSnapshot({
        conversationId: ActiveInterviewIntakeConversationId,
        lastSeq: 0,
        messages: [
          {
            id: "intake-opening",
            role: "assistant",
            text: "我先看一下你的简历和项目。",
            images: [],
            status: "complete",
          },
        ],
      });
      return { snapshot };
    }),
    sendInterviewIntakeMessage: vi.fn(
      async (text: string, images: Array<{ name: string; dataUrl: string }>) => {
        const prior = snapshotFor(ActiveInterviewIntakeConversationId);
        const snapshot = saveSnapshot({
          ...prior,
          messages: [
            ...prior.messages,
            {
              id: `user-${prior.messages.length + 1}`,
              role: "user",
              text,
              images,
              status: "complete",
            },
          ],
        });
        return { turnId: "turn-1", snapshot };
      },
    ),
    getInterviewIntakeSnapshot: vi.fn(async () => snapshotFor(ActiveInterviewIntakeConversationId)),
    readInterviewIntakeEvents: vi.fn(async () => []),
    cancelTurn: vi.fn(),
    onSessionFrame: vi.fn((listener: (frame: SessionFrame) => void) => {
      sessionFrameListeners.add(listener);
      return () => {
        sessionFrameListeners.delete(listener);
      };
    }),
    onLiveFrame: vi.fn((listener: (frame: LiveFrame) => void) => {
      liveFrameListeners.add(listener);
      return () => {
        liveFrameListeners.delete(listener);
      };
    }),
    startRegionCapture: vi.fn().mockResolvedValue({
      dataUrl: "data:image/png;base64,QUJD",
      height: 200,
      ok: true,
      width: 300,
    }),
  };
}

function emptySnapshot(id = conversationId): ConversationSnapshot {
  return { conversationId: id, lastSeq: 0, messages: [] };
}

/** live-only 事件不进 durable 历史：它们只改变瞬时观感，由条目或快照兜底。 */
function isLiveOnly(event: AgentStreamEvent): event is AgentLiveOnlyEvent {
  return (
    event.type === "text-delta" ||
    event.type === "reasoning-delta" ||
    event.type === "tool-input-delta" ||
    event.type === "tool-output-delta" ||
    event.type === "retry" ||
    event.type === "error"
  );
}

export function clickAnswerScreenshot() {
  if (!screen.queryByRole("button", { name: "截图提问" })) {
    fireEvent.click(screen.getByRole("button", { name: /^(对话|答题|面试)$/ }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "答题" }));
  }
  fireEvent.click(screen.getByRole("button", { name: "截图提问" }));
}
