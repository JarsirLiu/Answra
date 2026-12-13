/**
 * 浮条测试用的桥接对象：快照存储、帧日志与各域命令的假实现。
 *
 * 流式分片如何折叠成条目在 `conversationStream`；这里只保留「命令进来、快照与帧出去」。
 */
import type { ConversationMessage, ConversationSnapshot } from "@answra/shared";
import {
  ActiveInterviewAssistConversationId,
  ActiveInterviewConversationId,
  ActiveInterviewIntakeConversationId,
} from "@answra/shared";
import type { AgentStreamEvent, LiveFrame, SessionFrame, SessionItem } from "@answra/shared/schema";
import { vi } from "vitest";
import { createStreamRecorder, turnIdFor } from "./conversationStream";
import {
  conversationState,
  emptySnapshot,
  isLiveOnly,
  liveFrameListeners,
  publishLiveFrame,
  publishSessionFrame,
  sessionFrameListeners,
  testItemFrame,
} from "./sessionFrames";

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

  const recordStream = createStreamRecorder({
    currentConversationId: () => conversationState.emittedConversationId,
    snapshotFor,
    saveSnapshot,
    publishItem,
    publishLive,
  });

  conversationState.emit = ({ runId, chunk }) => recordStream(runId, chunk);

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
    getInterviewRehearsalSnapshot: vi.fn(async (id?: string) =>
      snapshotFor(id ?? ActiveInterviewConversationId),
    ),
    // 打开只读取已有事实：新会话是空的，开场由 beginInterviewRehearsal 显式触发。
    openInterviewRehearsal: vi.fn(async (id?: string) => ({
      snapshot: snapshotFor(id ?? ActiveInterviewConversationId),
    })),
    // 每次「开始面试演练」都会先建一条新会话；这里只落一个空快照。
    newInterviewConversation: vi.fn(async (id: string) => ({
      snapshot: saveSnapshot(emptySnapshot(id)),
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
