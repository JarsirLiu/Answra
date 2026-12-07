import { describe, expect, it } from "vitest";
import {
  applyConversationSnapshot,
  type ConversationView,
  EMPTY_CONVERSATION_VIEW,
  overlayLiveFrame,
} from "../src/app/conversationView";
import { CONVERSATION, live, streamingView } from "./support/conversationViewFixtures";

describe("conversation live overlay", () => {
  it("keeps snapshot messages and appends streamed text to the active assistant", () => {
    const view = applyConversationSnapshot(EMPTY_CONVERSATION_VIEW, {
      conversationId: CONVERSATION,
      lastSeq: 0,
      activeMessageId: "run-1",
      messages: [
        { id: "user-1", role: "user", text: "请自我介绍", images: [], status: "complete" },
        { id: "run-1", role: "assistant", text: "", images: [], status: "streaming" },
      ],
    });
    const next = overlayLiveFrame(
      view,
      live({ type: "text-delta", partId: "text-1", delta: "先说经历" }),
    );
    expect(next.messages[1]).toMatchObject({ text: "先说经历", status: "streaming" });
  });

  it("keeps reasoning and rate-limit retry as separate live-only states", () => {
    const thinking = overlayLiveFrame(
      streamingView(),
      live({ type: "reasoning-delta", partId: "reasoning-1", delta: "先想" }),
    );
    expect(thinking.messages[0]).toMatchObject({ thinking: true, waitingForStream: false });

    const retrying = overlayLiveFrame(
      thinking,
      live({
        type: "retry",
        kind: "rate-limit",
        attempt: 1,
        maxRetries: 5,
        delayMs: 5_000,
        statusCode: 429,
      }),
    );
    expect(retrying.messages[0]?.thinking).toBe(true);
    expect(retrying.retry).toMatchObject({
      kind: "rate-limit",
      attempt: 1,
      maxRetries: 5,
      statusCode: 429,
    });
    expect(retrying.retryMessageId).toBe("run-1");
  });

  it("shows the accepted turn indicator until live content arrives", () => {
    const accepted = applyConversationSnapshot(EMPTY_CONVERSATION_VIEW, {
      conversationId: CONVERSATION,
      lastSeq: 0,
      activeTurnId: "turn-1",
      activeMessageId: "run-1",
      messages: [{ id: "run-1", role: "assistant", text: "", images: [], status: "streaming" }],
    });
    expect(accepted.messages[0]?.waitingForStream).toBe(true);
    const thinking = overlayLiveFrame(
      accepted,
      live({ type: "reasoning-delta", partId: "reasoning-1", delta: "先想" }),
    );
    expect(thinking.messages[0]).toMatchObject({ waitingForStream: false, thinking: true });
  });

  it("clears a previous model error and retry when live content resumes", () => {
    const view: ConversationView = {
      lastSeq: 1,
      error: "Cannot connect to API",
      retryMessageId: "run-2",
      retry: { kind: "network-error", attempt: 2, maxRetries: 2 },
      messages: [{ id: "run-2", role: "assistant", text: "", status: "streaming" }],
    };
    const next = overlayLiveFrame(
      view,
      live({ type: "text-delta", partId: "text-1", delta: "重试后" }, "run-2"),
    );
    expect(next.error).toBeUndefined();
    expect(next.retry).toBeUndefined();
    expect(next.retryMessageId).toBeUndefined();
  });

  it("attributes a live model error to the message that requested it", () => {
    const next = overlayLiveFrame(
      streamingView(),
      live({ type: "error", errorText: "Cannot connect to API" }),
    );
    expect(next.error).toBe("Cannot connect to API");
    expect(next.messages[0]).toMatchObject({
      id: "run-1",
      errorText: "Cannot connect to API",
    });
  });
});
