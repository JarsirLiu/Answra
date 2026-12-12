import type {
  ConversationMessage,
  ConversationSnapshot,
  InterviewSessionMode,
} from "@answra/shared";
import { describe, expect, it, vi } from "vitest";
import type { AgentExecutor, AgentModelRequest } from "../../src/core/agent/definition";
import type {
  StepRunContext,
  StepRunner,
  StepRunnerResult,
  StepStart,
} from "../../src/core/session/contracts";
import { SessionFrameBus } from "../../src/core/session/sessionFrameBus";
import { MemoryConversationStore } from "../../src/core/transcript/memoryStore";
import type { InterviewRehearsalInput } from "../../src/interview/agent";
import { INTERVIEW_REHEARSAL_AGENT_ID } from "../../src/interview/agent";
import { InterviewApplication } from "../../src/interview/application";
import {
  type CommittedInterviewTurn,
  conversationId,
  sessionId,
  turnId,
} from "../../src/interview/contracts";
import { samplePngDataUrl } from "../core/image/fixtures";

const MODEL_REQUEST: AgentModelRequest = { system: "interview", messages: [] };

function turn(): CommittedInterviewTurn {
  return {
    sessionId: sessionId("session-1"),
    conversationId: conversationId("conversation-1"),
    turnId: turnId("session-1:u1"),
    version: 0,
    status: "committed",
    chunks: [],
    missingChunkIndexes: [],
  };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function createHarness({
  hold,
  withoutEndpoint,
  mode = "rehearsal",
  abortable = false,
  stepRunner: injectedStepRunner,
  sessionFrames,
  onAssistantReply,
}: {
  hold?: boolean;
  withoutEndpoint?: boolean;
  mode?: InterviewSessionMode;
  abortable?: boolean;
  /** 需要在流式过程中产出正文或断言 live 帧的用例显式注入执行器。 */
  stepRunner?: StepRunner;
  sessionFrames?: SessionFrameBus;
  onAssistantReply?: (conversationId: string, message: ConversationMessage) => void;
} = {}) {
  const store = new MemoryConversationStore();
  const snapshots: ConversationSnapshot[] = [];
  const prepared: InterviewRehearsalInput[] = [];
  const steps: StepStart[] = [];
  const gate = hold ? deferred() : undefined;
  const executor: AgentExecutor<InterviewRehearsalInput> = {
    prepare: vi.fn(async (input) => {
      prepared.push(input);
      return MODEL_REQUEST;
    }),
  };
  const stepRunner: StepRunner = injectedStepRunner ?? {
    async run(
      step: StepStart,
      _context: StepRunContext,
      signal: AbortSignal,
    ): Promise<StepRunnerResult> {
      steps.push(step);
      if (gate) {
        if (abortable) {
          await new Promise<void>((resolve) => {
            if (signal.aborted) {
              resolve();
              return;
            }
            signal.addEventListener("abort", () => resolve(), { once: true });
            void gate.promise.then(resolve);
          });
        } else {
          await gate.promise;
        }
      }
      if (signal.aborted) return { outcome: "aborted" };
      return { outcome: "completed", finishReason: "stop" };
    },
  };
  const agentRuntime = {
    chatContextWindow: () => undefined,
    hasChatEndpoint: () => !withoutEndpoint,
    chatEndpoint: () => ({ baseUrl: "http://localhost", model: "text.chat" }),
    generateText: vi.fn(async () => "summary"),
    modelTokenProvider: () => async () => "token",
  } as unknown as ConstructorParameters<typeof InterviewApplication>[0]["agentRuntime"];
  const app = new InterviewApplication({
    agentRuntime,
    store,
    executor,
    authorAgentId: INTERVIEW_REHEARSAL_AGENT_ID,
    mode,
    requestAccessToken: vi.fn(async () => "token"),
    stepRunner,
    sessionFrames,
    onAssistantReply,
    onSnapshot: async (snapshot) => {
      snapshots.push(snapshot);
    },
    onTurnCommitted: vi.fn(),
    onError: vi.fn(),
  });
  app.setWorkspaceRoot("C:/workspace");
  app.setInterviewDataRoot("C:/data/interview");
  return {
    app,
    snapshots,
    prepared,
    steps,
    release: () => gate?.resolve(),
  };
}

describe("InterviewApplication", () => {
  it("writes the user turn, publishes its snapshot, and replies through one Session Turn", async () => {
    const { app, snapshots, steps, release } = createHarness({ hold: true });

    await app.createConversation("conversation-1");
    app.start();
    await app.turnSettled("conversation-1", [turn()], "请自我介绍");

    expect(snapshots[0]?.messages).toEqual([
      expect.objectContaining({ role: "user", text: "请自我介绍" }),
    ]);
    const active = await app.getSnapshot("conversation-1");
    if (active.activeTurnId === undefined || active.activeMessageId === undefined)
      throw new Error("reply should own an assistant placeholder");
    release?.();
    await app.waitForTurn("conversation-1", active.activeTurnId);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toEqual(
      expect.objectContaining({ sessionId: "conversation-1", source: "reply", index: 0 }),
    );
    const snapshot = await app.getSnapshot("conversation-1");
    expect(snapshot.messages.map((message) => [message.role, message.status])).toEqual([
      ["user", "complete"],
      ["assistant", "complete"],
    ]);
  });

  it("releases a conversation by aborting its active reply", async () => {
    const { app } = createHarness({ hold: true, abortable: true });

    await app.createConversation("conversation-1");
    app.start();
    await app.turnSettled("conversation-1", [turn()], "请自我介绍");
    const active = await app.getSnapshot("conversation-1");
    expect(active.activeTurnId).toBeDefined();

    await app.releaseConversation("conversation-1");

    const snapshot = await app.getSnapshot("conversation-1");
    expect(snapshot.activeTurnId).toBeUndefined();
    expect(snapshot.activeMessageId).toBeUndefined();
    // 释放只丢运行时，不改写已落账的事实：活动回复正常收口为 interrupted。
    expect(snapshot.messages.map((message) => [message.role, message.status])).toEqual([
      ["user", "complete"],
      ["assistant", "interrupted"],
    ]);
  });

  it("sends rehearsal text through the same reply path and resolves by turn id", async () => {
    const { app, snapshots, steps } = createHarness();

    await app.createConversation("conversation-1");
    const result = await app.sendText("conversation-1", "帮我看一下简历");
    await app.waitForTurn("conversation-1", result.turnId);

    expect(result.snapshot.messages[0]).toEqual(
      expect.objectContaining({ role: "user", text: "帮我看一下简历" }),
    );
    const messageId = result.snapshot.activeMessageId;
    expect(messageId).toBeDefined();
    expect(snapshots.some((snapshot) => snapshot.activeMessageId === messageId)).toBe(true);
    expect(steps[0]).toEqual(expect.objectContaining({ source: "reply" }));
  });

  it("records pasted images on the intake user message", async () => {
    const { app, snapshots, steps } = createHarness();
    const image = { name: "简历.png", dataUrl: samplePngDataUrl() };

    await app.createConversation("conversation-1");
    const result = await app.sendMessage("conversation-1", { text: "", images: [image] });
    await app.waitForTurn("conversation-1", result.turnId);

    expect(result.snapshot.messages[0]).toEqual(
      expect.objectContaining({ role: "user", text: "", images: [image] }),
    );
    expect(snapshots.at(-1)?.messages[0]?.images).toEqual([image]);
    expect(steps[0]).toEqual(expect.objectContaining({ source: "reply" }));
  });

  it("rejects intake images that are not supported media types", async () => {
    const { app } = createHarness();

    await app.createConversation("conversation-1");
    await expect(
      app.sendMessage("conversation-1", {
        text: "",
        images: [{ name: "note.txt", dataUrl: "data:text/plain;base64,QUJD" }],
      }),
    ).rejects.toThrow("图片格式仅支持 PNG、JPEG、WebP 或 GIF");
  });

  it("clears the session back to an empty snapshot and begins a fresh rehearsal", async () => {
    const { app, steps } = createHarness();

    const first = await app.beginSession("conversation-1");
    await app.waitForTurn("conversation-1", first.turnId as string);
    expect((await app.getSnapshot("conversation-1")).messages).toHaveLength(1);

    const cleared = await app.clearConversation("conversation-1");
    expect(cleared.messages).toEqual([]);
    expect(cleared.lastSeq).toBe(0);

    const second = await app.beginSession("conversation-1");
    expect(second.turnId).toBeDefined();
    await app.waitForTurn("conversation-1", second.turnId as string);
    expect(steps).toHaveLength(2);
    expect(steps[1]).toEqual(expect.objectContaining({ source: "opening", index: 0 }));
  });

  it("opens a rehearsal session without starting the model", async () => {
    const { app, steps } = createHarness();

    const result = await app.open("conversation-1");

    expect(result.snapshot.messages).toEqual([]);
    expect(steps).toHaveLength(0);
  });

  it("starts the opening only when the session is explicitly begun", async () => {
    const { app, steps, release } = createHarness({ hold: true });

    const result = await app.beginSession("conversation-1");

    expect(result.turnId).toBeDefined();
    expect(result.snapshot.messages).toEqual([
      expect.objectContaining({ role: "assistant", status: "streaming" }),
    ]);
    release();
    await app.waitForTurn("conversation-1", result.turnId as string);
    expect(steps[0]).toEqual(expect.objectContaining({ source: "opening", index: 0 }));
    expect((await app.getSnapshot("conversation-1")).messages).toEqual([
      expect.objectContaining({ role: "assistant", status: "complete" }),
    ]);
  });

  it("never starts an assist opening and rejects explicit begin", async () => {
    const { app, steps } = createHarness({ mode: "assist" });

    const opened = await app.open("conversation-1");
    await expect(app.beginSession("conversation-1")).rejects.toThrow("面试辅助不支持主动开场");

    expect(opened.snapshot.messages).toEqual([]);
    expect(steps).toHaveLength(0);
  });

  it("keeps the intake guided opening", async () => {
    const { app, steps } = createHarness({ mode: "intake" });

    const result = await app.beginSession("conversation-1");

    expect(result.turnId).toBeDefined();
    await app.waitForTurn("conversation-1", result.turnId as string);
    expect(steps[0]).toEqual(expect.objectContaining({ source: "opening" }));
  });

  it("does not start a second opening when the session already has messages", async () => {
    const { app, steps } = createHarness();

    const first = await app.beginSession("conversation-1");
    await app.waitForTurn("conversation-1", first.turnId as string);
    const result = await app.beginSession("conversation-1");

    expect(result.turnId).toBeUndefined();
    expect(steps).toHaveLength(1);
  });

  it("opens a handoff turn even when history exists and consumes it once", async () => {
    const { app, steps } = createHarness();

    const first = await app.beginSession("conversation-1");
    if (first.turnId === undefined) throw new Error("first opening should start");
    await app.waitForTurn("conversation-1", first.turnId);
    // 交接属于内部阶段切换：即使引导就绪标志为假也必须开场。
    app.setProfileReady(false);
    app.setHandoffTask("conversation-1", "补充项目指标，保留未知字段");

    const result = await app.beginSession("conversation-1");
    if (result.turnId === undefined) throw new Error("handoff should start an opening turn");
    await app.waitForTurn("conversation-1", result.turnId);
    expect(steps.at(-1)).toEqual(expect.objectContaining({ source: "opening" }));

    // 交接只兑现一次；再次打开回到普通恢复。
    const next = await app.beginSession("conversation-1");
    expect(next.turnId).toBeUndefined();
    // 普通 open 永远不消费交接，也不会开场。
    const plain = await app.open("conversation-1");
    expect(plain).not.toHaveProperty("turnId");
  });

  it("keeps the handoff pending across reply turns", async () => {
    const { app } = createHarness();

    await app.createConversation("conversation-1");
    app.setHandoffTask("conversation-1", "补充项目指标");
    const reply = await app.sendText("conversation-1", "继续");
    await app.waitForTurn("conversation-1", reply.turnId);

    // 普通回复不消费交接；下一次 opening 仍然带着它。
    const opened = await app.beginSession("conversation-1");
    expect(opened.turnId).toBeDefined();
  });

  it("opens an empty session without an opening turn when no model endpoint is configured", async () => {
    const { app, steps } = createHarness({ withoutEndpoint: true });

    const result = await app.beginSession("conversation-1");

    expect(result.turnId).toBeUndefined();
    expect(result.snapshot.messages).toEqual([]);
    expect(steps).toHaveLength(0);
  });

  it("waits for the user instead of opening when the profile is not ready", async () => {
    const { app, steps } = createHarness();
    app.setProfileReady(false);

    const result = await app.beginSession("conversation-1");

    expect(result.turnId).toBeUndefined();
    expect(result.snapshot.messages).toEqual([]);
    expect(steps).toHaveLength(0);
  });

  it("still replies to a user message when the profile is not ready", async () => {
    const { app, steps } = createHarness();
    app.setProfileReady(false);
    await app.createConversation("conversation-1");

    const reply = await app.sendText("conversation-1", "你好");
    await app.waitForTurn("conversation-1", reply.turnId);

    expect(steps).toHaveLength(1);
    expect(steps[0]).toEqual(expect.objectContaining({ source: "reply" }));
  });

  it("reports a settled assistant message with the same id as its live text deltas", async () => {
    const sessionFrames = new SessionFrameBus();
    const liveMessageIds = new Set<string>();
    sessionFrames.subscribe({
      onLiveFrame: (frame) => {
        if (frame.event.type === "text-delta") liveMessageIds.add(frame.messageId);
      },
    });
    const replies: Array<{ conversationId: string; messageId: string }> = [];
    const { app } = createHarness({
      sessionFrames,
      onAssistantReply: (conversationId, message) =>
        replies.push({ conversationId, messageId: message.id }),
      stepRunner: {
        async run(_step, context) {
          const partId = "part-1";
          await context.events.append({ type: "text-start", partId });
          await context.events.append({ type: "text-delta", partId, delta: "你好，我们先从" });
          await context.events.append({ type: "text-delta", partId, delta: "自我介绍开始。" });
          await context.events.append({ type: "text-end", partId });
          return { outcome: "completed", finishReason: "stop" };
        },
      },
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
