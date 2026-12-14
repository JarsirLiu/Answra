import { describe, expect, it } from "vitest";
import { MemoryConversationStore } from "../../../src/core/transcript/memoryStore";

const userMessage = (id: string, text = "question") => ({
  id,
  role: "user" as const,
  text,
  images: [],
  status: "complete" as const,
});

describe("memory conversation transcript store", () => {
  it("appends user messages and creates an assistant placeholder for a turn", async () => {
    const store = new MemoryConversationStore();
    await store.create("conversation");
    await store.appendUserMessage("conversation", userMessage("user-0", "hello"));
    await store.beginSessionTurn("conversation", {
      turnId: "turn-1",
      messageId: "assistant-1",
      authorAgentId: "general",
      userMessage: userMessage("user-1"),
    });

    await expect(store.load("conversation")).resolves.toMatchObject({
      activeTurnId: "turn-1",
      activeMessageId: "assistant-1",
      messages: [
        { id: "user-0", text: "hello", status: "complete" },
        { id: "user-1", role: "user", status: "complete" },
        { id: "assistant-1", role: "assistant", status: "streaming", authorAgentId: "general" },
      ],
    });
  });

  it("projects stream events and closes assistant messages by outcome", async () => {
    const store = new MemoryConversationStore();
    await store.create("stream");
    await store.beginSessionTurn("stream", {
      turnId: "turn-1",
      messageId: "assistant-1",
      authorAgentId: "general",
      userMessage: userMessage("user-1"),
    });
    await store.applySessionStreamEvent("stream", "assistant-1", {
      type: "text-delta",
      partId: "text-1",
      delta: "answer",
    });
    await store.applySessionStreamEvent("stream", "assistant-1", {
      type: "text-end",
      partId: "text-1",
    });
    await store.applySessionStreamEvent("stream", "assistant-1", {
      type: "reasoning-start",
      partId: "reason-1",
    });
    await store.applySessionStreamEvent("stream", "assistant-1", {
      type: "reasoning-delta",
      partId: "reason-1",
      delta: "think",
    });
    await store.applySessionStreamEvent("stream", "assistant-1", {
      type: "reasoning-end",
      partId: "reason-1",
    });
    await store.applySessionStreamEvent("stream", "assistant-1", {
      type: "tool-call",
      toolCallId: "tool-1",
      toolName: "Search",
      input: { query: "topic" },
    });
    await store.applySessionStreamEvent("stream", "assistant-1", {
      type: "tool-result",
      toolCallId: "tool-1",
      output: "result",
    });
    await store.finishSessionAssistant("stream", "assistant-1", "completed");
    await store.finishSessionTurn("stream", "turn-1");

    await expect(store.load("stream")).resolves.toMatchObject({
      activeMessageId: undefined,
      messages: [
        { id: "user-1" },
        {
          id: "assistant-1",
          text: "answer",
          reasoning: "think",
          status: "complete",
          parts: [
            { id: "text-1", kind: "text", text: "answer", state: "completed" },
            { id: "reason-1", kind: "reasoning", text: "think", state: "completed" },
            {
              id: "tool-1",
              kind: "tool",
              toolName: "Search",
              state: "completed",
              output: "result",
            },
          ],
        },
      ],
    });
  });

  it.each([
    ["failed", "failed"],
    ["aborted", "interrupted"],
  ] as const)(
    "settles unfinished parts when the assistant outcome is %s",
    async (outcome, state) => {
      const store = new MemoryConversationStore();
      await store.create("terminal");
      await store.beginSessionTurn("terminal", {
        turnId: "turn-1",
        messageId: "assistant-1",
        authorAgentId: "general",
        userMessage: userMessage("user-1"),
      });
      await store.applySessionStreamEvent("terminal", "assistant-1", {
        type: "text-start",
        partId: "text-1",
      });
      await store.applySessionStreamEvent("terminal", "assistant-1", {
        type: "tool-call",
        toolCallId: "tool-1",
        toolName: "Search",
        input: {},
      });
      await store.finishSessionAssistant("terminal", "assistant-1", outcome);

      await expect(store.load("terminal")).resolves.toMatchObject({
        messages: [
          expect.anything(),
          {
            status: state,
            parts: [
              { id: "text-1", state },
              { id: "tool-1", state },
            ],
          },
        ],
      });
    },
  );

  it("advances the durable cursor monotonically and resets it on clear", async () => {
    const store = new MemoryConversationStore();
    await store.create("cursor");
    await store.advanceLastSeq("cursor", 3);
    await store.advanceLastSeq("cursor", 2);
    expect((await store.load("cursor")).lastSeq).toBe(3);
    await store.advanceLastSeq("cursor", 4);
    await store.clear("cursor");
    expect((await store.load("cursor")).lastSeq).toBe(0);
    await expect(store.advanceLastSeq("cursor", -1)).rejects.toThrow("非负整数");
  });

  it("clears only when idle and preserves the seeded Bot roster and owner", async () => {
    const store = new MemoryConversationStore();
    const seed = {
      activeAgentId: "candidate",
      participantAgentIds: ["candidate", "intake"],
      bots: [
        { id: "candidate", name: "Candidate", role: "candidate" },
        { id: "intake", name: "Intake", role: "intake" },
      ],
    };
    await store.create("team", seed);
    await store.beginSessionTurn("team", {
      turnId: "turn-1",
      messageId: "assistant-1",
      authorAgentId: "candidate",
      userMessage: userMessage("user-1"),
    });
    await store.clear("team");
    expect((await store.load("team")).activeMessageId).toBe("assistant-1");
    await store.finishSessionAssistant("team", "assistant-1", "completed");
    await store.finishSessionTurn("team", "turn-1");
    // owner 变化必须来自真实 Turn：intake 接待一轮后，clear 仍要回到 seed 的 owner。
    await store.beginSessionTurn("team", {
      turnId: "turn-2",
      messageId: "assistant-2",
      authorAgentId: "intake",
      userMessage: userMessage("user-2"),
    });
    await store.finishSessionAssistant("team", "assistant-2", "completed");
    await store.finishSessionTurn("team", "turn-2");
    await store.clear("team");
    await expect(store.load("team")).resolves.toMatchObject({
      messages: [],
      activeAgentId: "candidate",
      participantAgentIds: ["candidate", "intake"],
      bots: seed.bots,
    });
  });

  it("records a handoff atomically and switches the owner to the target", async () => {
    const store = new MemoryConversationStore();
    await store.create("team", {
      activeAgentId: "candidate",
      participantAgentIds: ["candidate", "intake"],
    });
    await store.beginSessionTurn("team", {
      turnId: "turn-1",
      messageId: "assistant-1",
      authorAgentId: "candidate",
      userMessage: userMessage("user-1"),
    });

    await store.recordHandoff("team", {
      id: "handoff-1",
      fromAgentId: "candidate",
      toAgentId: "intake",
      task: "整理资料",
      sourceMessageId: "assistant-1",
      nextMessageId: "assistant-2",
    });

    const snapshot = await store.load("team");
    expect(snapshot).toMatchObject({
      activeAgentId: "intake",
      activeMessageId: "assistant-2",
      messages: [
        { id: "user-1", role: "user" },
        { id: "assistant-1", authorAgentId: "candidate", status: "complete" },
        {
          id: "handoff-1",
          role: "assistant",
          authorAgentId: "candidate",
          audience: { kind: "bot", agentId: "intake" },
          text: "整理资料",
          status: "complete",
        },
        { id: "assistant-2", role: "assistant", authorAgentId: "intake", status: "streaming" },
      ],
    });
    // 与折叠结果同形：交接消息不携带 parts，避免重启/远程快照校验出现两套形状。
    expect(snapshot.messages.find((message) => message.id === "handoff-1")?.parts).toBeUndefined();
  });

  it("rejects an invalid handoff without mutating the transcript", async () => {
    const store = new MemoryConversationStore();
    await store.create("team", {
      activeAgentId: "candidate",
      participantAgentIds: ["candidate", "intake"],
    });
    await store.beginSessionTurn("team", {
      turnId: "turn-1",
      messageId: "assistant-1",
      authorAgentId: "candidate",
      userMessage: userMessage("user-1"),
    });
    const before = await store.load("team");
    const input = {
      id: "handoff-1",
      fromAgentId: "candidate",
      toAgentId: "intake",
      task: "整理资料",
      sourceMessageId: "assistant-1",
      nextMessageId: "assistant-2",
    };

    await expect(store.recordHandoff("team", { ...input, toAgentId: "candidate" })).rejects.toThrow(
      "交接目标不能是当前 Bot",
    );
    await expect(store.recordHandoff("team", { ...input, task: "   " })).rejects.toThrow(
      "交接内容无效或过长",
    );
    await expect(
      store.recordHandoff("team", { ...input, sourceMessageId: "missing" }),
    ).rejects.toThrow("交接源不是当前活动消息");
    await expect(store.recordHandoff("team", { ...input, toAgentId: "outsider" })).rejects.toThrow(
      "Bot 不在当前会话参与者中：outsider",
    );
    await expect(store.load("team")).resolves.toEqual(before);
  });

  it("fails closed when the session has no participant roster", async () => {
    const store = new MemoryConversationStore();
    await store.create("legacy");
    await store.beginSessionTurn("legacy", {
      turnId: "turn-1",
      messageId: "assistant-1",
      authorAgentId: "general",
      userMessage: userMessage("user-1"),
    });

    await expect(
      store.recordHandoff("legacy", {
        id: "handoff-1",
        fromAgentId: "general",
        toAgentId: "intake",
        task: "整理资料",
        sourceMessageId: "assistant-1",
        nextMessageId: "assistant-2",
      }),
    ).rejects.toThrow("会话缺少参与者名单，不能执行交接");
  });

  it("discards an empty streaming assistant but keeps a message with content", async () => {
    const store = new MemoryConversationStore();
    await store.create("team", {
      activeAgentId: "candidate",
      participantAgentIds: ["candidate", "intake"],
    });
    await store.beginSessionTurn("team", {
      turnId: "turn-1",
      messageId: "assistant-1",
      authorAgentId: "candidate",
      userMessage: userMessage("user-1"),
    });
    await store.recordHandoff("team", {
      id: "handoff-1",
      fromAgentId: "candidate",
      toAgentId: "intake",
      task: "整理资料",
      sourceMessageId: "assistant-1",
      nextMessageId: "assistant-2",
    });

    await expect(store.discardEmptyAssistant("team", "assistant-2")).resolves.toBe(true);
    await expect(store.load("team")).resolves.toMatchObject({
      activeAgentId: "intake",
      activeMessageId: undefined,
      messages: [
        { id: "user-1" },
        { id: "assistant-1", status: "complete" },
        expect.objectContaining({ id: "handoff-1" }),
      ],
    });

    await store.beginSessionTurn("team", {
      turnId: "turn-2",
      messageId: "assistant-3",
      authorAgentId: "intake",
      userMessage: userMessage("user-2"),
    });
    await store.applySessionStreamEvent("team", "assistant-3", {
      type: "text-delta",
      partId: "text-1",
      delta: "已有内容",
    });
    await expect(store.discardEmptyAssistant("team", "assistant-3")).resolves.toBe(false);
  });
});
