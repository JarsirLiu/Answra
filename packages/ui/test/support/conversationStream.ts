/**
 * 把 UI 流式分片折叠成 durable 条目帧。
 *
 * 这是测试桥接里最长的一段状态机：live 增量只发瞬时观感，文本/推理/工具
 * 在结束时才落成条目，`finish` / `abort` 写 `turn-end` 收口。
 * 从 `conversationBridge` 抽出来后，桥接对象只剩快照与帧日志。
 */
import type { ConversationMessage, ConversationSnapshot } from "@answra/shared";
import type { AgentStreamEvent, SessionItem } from "@answra/shared/schema";
import type { UIMessageChunk } from "ai";

const FRAME_AT = "2026-11-07T00:00:00.000Z";

export function turnIdFor(runId: string): string {
  return runId === "run-1" ? "turn-1" : `turn-${runId}`;
}

interface StreamRecorderDeps {
  /** 当前发送目标；切换会话时流式缓冲必须清空。 */
  currentConversationId(): string;
  snapshotFor(id: string): ConversationSnapshot;
  saveSnapshot(snapshot: ConversationSnapshot): ConversationSnapshot;
  publishItem(id: string, item: Omit<SessionItem, "seq">, runId: string): void;
  publishLive(id: string, runId: string, event: AgentStreamEvent): void;
}

/**
 * 返回 `record(runId, chunk)`。内部缓冲按会话隔离：`conversationState` 换会话时
 * 旧缓冲必须丢弃，否则新会话会继承上一条流的部分文本。
 */
export function createStreamRecorder(deps: StreamRecorderDeps) {
  const messages: ConversationMessage[] = [];
  const textByPart = new Map<string, string>();
  const reasoningByPart = new Map<string, string>();
  const toolCallCounts = new Map<string, number>();
  const errorByRun = new Map<string, string>();
  let scopeId = "";

  return function record(runId: string, chunk: UIMessageChunk): void {
    const id = deps.currentConversationId();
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
          deps.publishLive(id, runId, stream);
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
          const snapshot = deps.snapshotFor(id);
          const assistantText =
            messages.find((message) => message.id === runId)?.text ?? stream.delta;
          deps.saveSnapshot({
            ...snapshot,
            messages: snapshot.messages.map((message) =>
              message.id === runId ? { ...message, text: assistantText } : message,
            ),
          });
          break;
        }
        case "text-end":
          deps.publishItem(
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
          deps.publishLive(id, runId, stream);
          break;
        }
        case "reasoning-end":
          deps.publishItem(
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
          deps.publishItem(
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
          deps.publishItem(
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
          deps.publishItem(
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
          deps.publishLive(id, runId, stream);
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
      deps.publishItem(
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
      const snapshot = deps.snapshotFor(id);
      deps.saveSnapshot({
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
