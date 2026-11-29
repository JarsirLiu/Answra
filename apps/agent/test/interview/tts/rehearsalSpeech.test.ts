import { describe, expect, it, vi } from "vitest";
import type { AgentExecutor, AgentModelRequest } from "../../../src/core/agent/definition";
import type { StepRunner } from "../../../src/core/session/contracts";
import { SessionFrameBus } from "../../../src/core/session/sessionFrameBus";
import { MemoryConversationStore } from "../../../src/core/transcript/memoryStore";
import type { InterviewRehearsalInput } from "../../../src/interview/agent";
import { INTERVIEW_REHEARSAL_AGENT_ID } from "../../../src/interview/agent";
import { InterviewApplication } from "../../../src/interview/application";
import {
  rehearsalSpeechAbort,
  rehearsalSpeechClose,
  rehearsalSpeechDelta,
  rehearsalSpeechFinal,
} from "../../../src/interview/tts/rehearsalSpeech";

const MODEL_REQUEST: AgentModelRequest = { system: "interview", messages: [] };

describe("rehearsalSpeechDelta", () => {
  it("keeps each text delta as a non-final intent with an explicit sequence", () => {
    expect(rehearsalSpeechDelta("conversation-1", "message-1", 3, "你好。")).toEqual({
      conversationId: "conversation-1",
      messageId: "message-1",
      sequence: 3,
      delta: "你好。",
      final: false,
    });
  });
});

describe("rehearsalSpeechFinal", () => {
  it("closes the stream without appending any text", () => {
    expect(rehearsalSpeechFinal("conversation-1", "message-1", 4)).toEqual({
      conversationId: "conversation-1",
      messageId: "message-1",
      sequence: 4,
      delta: "",
      final: true,
    });
  });
});

describe("rehearsalSpeechAbort", () => {
  it("closes the stream with aborted so the host drops the buffered tail", () => {
    expect(rehearsalSpeechAbort("conversation-1", "message-1", 5)).toEqual({
      conversationId: "conversation-1",
      messageId: "message-1",
      sequence: 5,
      delta: "",
      final: true,
      aborted: true,
    });
  });
});

describe("rehearsalSpeechClose", () => {
  it("flushes only a completed turn", () => {
    expect(rehearsalSpeechClose("conversation-1", "message-1", 6, "completed")).toEqual(
      rehearsalSpeechFinal("conversation-1", "message-1", 6),
    );
    expect(rehearsalSpeechClose("conversation-1", "message-1", 6, "aborted")).toEqual(
      rehearsalSpeechAbort("conversation-1", "message-1", 6),
    );
    expect(rehearsalSpeechClose("conversation-1", "message-1", 6, "failed")).toEqual(
      rehearsalSpeechAbort("conversation-1", "message-1", 6),
    );
  });
});

describe("InterviewApplication rehearsal speech", () => {
  it("reports a settled assistant message with the same id as its live text deltas", async () => {
    const store = new MemoryConversationStore();
    const sessionFrames = new SessionFrameBus();
    const liveMessageIds = new Set<string>();
    sessionFrames.subscribe({
      onLiveFrame: (frame) => {
        if (frame.event.type === "text-delta") liveMessageIds.add(frame.messageId);
      },
    });
    const replies: Array<{ conversationId: string; messageId: string }> = [];
    const stepRunner: StepRunner = {
      async run(_step, context) {
        const partId = "part-1";
        await context.events.append({ type: "text-start", partId });
        await context.events.append({ type: "text-delta", partId, delta: "你好，我们先从" });
        await context.events.append({ type: "text-delta", partId, delta: "自我介绍开始。" });
        await context.events.append({ type: "text-end", partId });
        return { outcome: "completed", finishReason: "stop" };
      },
    };
    const agentRuntime = {
      chatContextWindow: () => undefined,
      hasChatEndpoint: () => true,
      chatEndpoint: () => ({ baseUrl: "http://localhost", model: "text.chat" }),
      generateText: vi.fn(async () => "summary"),
      modelTokenProvider: () => async () => "token",
    } as unknown as ConstructorParameters<typeof InterviewApplication>[0]["agentRuntime"];
    const executor: AgentExecutor<InterviewRehearsalInput> = {
      prepare: vi.fn(async () => MODEL_REQUEST),
    };
    const app = new InterviewApplication({
      agentRuntime,
      store,
      executor,
      authorAgentId: INTERVIEW_REHEARSAL_AGENT_ID,
      mode: "rehearsal",
      requestAccessToken: vi.fn(async () => "token"),
      sessionItems: undefined,
      sessionFrames,
      stepRunner,
      onSnapshot: async () => undefined,
      onTurnCommitted: vi.fn(),
      onAssistantReply: (conversationId, message) =>
        replies.push({ conversationId, messageId: message.id }),
      onError: vi.fn(),
    });

    await app.createConversation("conversation-1");
    const result = await app.sendText("conversation-1", "开始演练");
    await app.waitForTurn("conversation-1", result.turnId);

    expect(replies).toHaveLength(1);
    const reply = replies[0];
    if (reply === undefined) throw new Error("assistant reply was not reported");
    expect(reply.conversationId).toBe("conversation-1");
    // 收口 final 必须命中同一条流；否则桌面会同时留下未关闭的旧流和新流。
    expect([...liveMessageIds]).toEqual([reply.messageId]);
  });
});
