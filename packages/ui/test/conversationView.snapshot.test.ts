import { describe, expect, it } from "vitest";
import {
  applyConversationSnapshot,
  EMPTY_CONVERSATION_VIEW,
  foldConversationFrame,
} from "../src/app/conversationView";
import {
  CONVERSATION,
  frame,
  streamingView,
  turnEndItem,
} from "./support/conversationViewFixtures";

describe("conversation snapshot projection", () => {
  it("restores assistant text, reasoning, and tool activity from transcript parts", () => {
    const restored = applyConversationSnapshot(EMPTY_CONVERSATION_VIEW, {
      conversationId: CONVERSATION,
      lastSeq: 0,
      messages: [
        {
          id: "run-1",
          role: "assistant",
          text: "legacy text",
          reasoning: "legacy reasoning",
          images: [],
          status: "complete",
          parts: [
            { id: "text-1", kind: "text", text: "part text", state: "completed" },
            { id: "reason-1", kind: "reasoning", text: "part reasoning", state: "completed" },
            {
              id: "tool-1",
              kind: "tool",
              toolCallId: "tool-1",
              toolName: "Search",
              state: "completed",
              input: { query: "topic" },
              output: "result",
            },
          ],
        },
      ],
    });

    expect(restored.messages[0]).toMatchObject({
      text: "part text",
      reasoning: "part reasoning",
      activities: [
        { id: "tool-1:input-ready", kind: "tool", label: "工具：Search" },
        { id: "tool-1:output", kind: "tool", label: "工具结果", text: "result" },
      ],
    });
    expect(restored.messages[0]?.parts?.map((part) => part.kind)).toEqual([
      "text",
      "reasoning",
      "tool",
    ]);
  });

  it("synthesizes ordered parts for legacy messages without persisted parts", () => {
    const restored = applyConversationSnapshot(EMPTY_CONVERSATION_VIEW, {
      conversationId: CONVERSATION,
      lastSeq: 0,
      messages: [
        {
          id: "run-1",
          role: "assistant",
          text: "legacy text",
          reasoning: "legacy reasoning",
          images: [],
          status: "complete",
        },
      ],
    });

    expect(restored.messages[0]?.parts?.map((part) => part.kind)).toEqual(["reasoning", "text"]);
  });

  it("preserves event-updated provider usage when snapshot carries estimate", () => {
    const withProvider = {
      lastSeq: 0,
      messages: [],
      contextUsage: {
        contextWindow: 200_000,
        usedTokens: 15_000,
        source: "provider" as const,
        updatedAt: "2026-11-19T12:00:00.000Z",
      },
    };
    const snapshot = applyConversationSnapshot(withProvider, {
      conversationId: CONVERSATION,
      lastSeq: 0,
      messages: [],
      contextUsage: {
        contextWindow: 200_000,
        usedTokens: 12_000,
        source: "estimate",
        updatedAt: "2026-11-19T12:00:00.000Z",
      },
    });

    expect(snapshot.contextUsage).toMatchObject({
      usedTokens: 15_000,
      source: "provider",
    });
  });

  it("accepts snapshot provider usage over view estimate", () => {
    const withEstimate = {
      lastSeq: 0,
      messages: [],
      contextUsage: {
        contextWindow: 200_000,
        usedTokens: 12_000,
        source: "estimate" as const,
        updatedAt: "2026-11-19T12:00:00.000Z",
      },
    };
    const snapshot = applyConversationSnapshot(withEstimate, {
      conversationId: CONVERSATION,
      lastSeq: 0,
      messages: [],
      contextUsage: {
        contextWindow: 200_000,
        usedTokens: 15_000,
        source: "provider",
        updatedAt: "2026-11-19T12:00:00.000Z",
      },
    });

    expect(snapshot.contextUsage).toMatchObject({
      usedTokens: 15_000,
      source: "provider",
    });
  });

  it("accepts a newer post-compaction estimate over the previous provider usage", () => {
    const withProvider = {
      lastSeq: 0,
      messages: [],
      contextUsage: {
        contextWindow: 200_000,
        usedTokens: 212_300,
        source: "provider" as const,
        updatedAt: "2026-11-20T12:00:00.000Z",
      },
    };
    const snapshot = applyConversationSnapshot(withProvider, {
      conversationId: CONVERSATION,
      lastSeq: 0,
      messages: [],
      contextUsage: {
        contextWindow: 200_000,
        usedTokens: 50_000,
        source: "compaction",
        updatedAt: "2026-11-20T12:00:01.000Z",
      },
    });

    expect(snapshot.contextUsage).toMatchObject({
      usedTokens: 50_000,
      source: "compaction",
    });
  });

  it("keeps provider usage when an older compaction snapshot arrives", () => {
    const withProvider = {
      lastSeq: 0,
      messages: [],
      contextUsage: {
        contextWindow: 200_000,
        usedTokens: 45_000,
        source: "provider" as const,
        updatedAt: "2026-11-20T12:00:01.000Z",
      },
    };
    const snapshot = applyConversationSnapshot(withProvider, {
      conversationId: CONVERSATION,
      lastSeq: 0,
      messages: [],
      contextUsage: {
        contextWindow: 200_000,
        usedTokens: 50_000,
        source: "compaction",
        updatedAt: "2026-11-20T12:00:00.000Z",
      },
    });

    expect(snapshot.contextUsage).toMatchObject({
      usedTokens: 45_000,
      source: "provider",
    });
  });

  it("initializes contextUsage from snapshot when view has none", () => {
    const snapshot = applyConversationSnapshot(EMPTY_CONVERSATION_VIEW, {
      conversationId: CONVERSATION,
      lastSeq: 0,
      messages: [],
      contextUsage: {
        contextWindow: 200_000,
        usedTokens: 5_000,
        source: "estimate",
        updatedAt: "2026-11-19T12:00:00.000Z",
      },
    });

    expect(snapshot.contextUsage).toMatchObject({
      usedTokens: 5_000,
      source: "estimate",
    });
  });

  it("restores a message-level error from the snapshot", () => {
    const view = applyConversationSnapshot(EMPTY_CONVERSATION_VIEW, {
      conversationId: CONVERSATION,
      lastSeq: 2,
      messages: [
        {
          id: "run-1",
          role: "assistant",
          text: "",
          images: [],
          status: "failed",
          errorText: "Cannot connect to API",
        },
      ],
    });
    expect(view.messages[0]?.errorText).toBe("Cannot connect to API");
  });

  it("clears the failure text when a snapshot brings a new user message", () => {
    const failed = foldConversationFrame(
      streamingView(),
      frame(2, turnEndItem("failed", { errorText: "Cannot connect to API" })),
    );
    expect(failed.error).toBe("Cannot connect to API");

    const next = applyConversationSnapshot(failed, {
      conversationId: CONVERSATION,
      lastSeq: 2,
      messages: [
        { id: "run-1", role: "assistant", text: "", images: [], status: "failed" },
        { id: "user-2", role: "user", text: "再试一次", images: [], status: "complete" },
      ],
    });
    expect(next.error).toBeUndefined();
  });

  it("keeps the failure text through the settling snapshot", () => {
    const view = {
      lastSeq: 0,
      error: "模型流未提供终态",
      messages: [{ id: "run-1", role: "assistant" as const, text: "", status: "failed" as const }],
    };
    const next = applyConversationSnapshot(view, {
      conversationId: CONVERSATION,
      lastSeq: 0,
      messages: [{ id: "run-1", role: "assistant", text: "", images: [], status: "failed" }],
    });
    expect(next.error).toBe("模型流未提供终态");
  });

  it("drops the failure text when the snapshot has no messages", () => {
    const view = {
      lastSeq: 0,
      error: "模型流未提供终态",
      messages: [{ id: "run-1", role: "assistant" as const, text: "", status: "failed" as const }],
    };
    const next = applyConversationSnapshot(view, {
      conversationId: CONVERSATION,
      lastSeq: 0,
      messages: [],
    });
    expect(next.error).toBeUndefined();
  });

  it("carries context compaction state from the snapshot", () => {
    const view = applyConversationSnapshot(EMPTY_CONVERSATION_VIEW, {
      conversationId: CONVERSATION,
      lastSeq: 0,
      messages: [],
      contextCompaction: {
        state: "failed",
        trigger: "auto",
        startedAt: "2026-11-13T10:00:00.000Z",
        updatedAt: "2026-11-13T10:00:01.000Z",
        finishedAt: "2026-11-13T10:00:01.000Z",
        errorText: "摘要模型不可用",
      },
    });

    expect(view.contextCompaction).toMatchObject({
      state: "failed",
      errorText: "摘要模型不可用",
    });
  });

  it("carries context usage and pruning state from the snapshot", () => {
    const view = applyConversationSnapshot(EMPTY_CONVERSATION_VIEW, {
      conversationId: CONVERSATION,
      lastSeq: 0,
      messages: [],
      contextUsage: {
        contextWindow: 256_000,
        usedTokens: 45_000,
        source: "provider",
        updatedAt: "2026-11-14T10:00:00.000Z",
      },
      contextPruning: {
        trigger: "auto",
        prunedCount: 2,
        savedTokens: 30_000,
        updatedAt: "2026-11-14T10:00:00.000Z",
      },
    });

    expect(view.contextUsage).toMatchObject({ usedTokens: 45_000, contextWindow: 256_000 });
    expect(view.contextPruning).toMatchObject({ prunedCount: 2, savedTokens: 30_000 });
  });
});
