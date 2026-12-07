import { describe, expect, it } from "vitest";
import {
  type ConversationView,
  foldConversationFrame,
  overlayLiveFrame,
} from "../src/app/conversationView";
import {
  AT,
  frame,
  live,
  streamingView,
  textItem,
  toolCallItem,
  toolResultItem,
  turnEndItem,
} from "./support/conversationViewFixtures";

describe("conversation frame folding", () => {
  it("folds a settled item into its message and advances the durable cursor", () => {
    const base: ConversationView = {
      lastSeq: 0,
      messages: [
        {
          id: "run-1",
          role: "assistant",
          text: "answer",
          images: [],
          status: "streaming",
          parts: [{ id: "text-1", kind: "text", text: "answer", state: "streaming" }],
        },
      ],
    };

    const folded = foldConversationFrame(base, frame(1, textItem("answer+")));

    expect(folded.lastSeq).toBe(1);
    expect(folded.messages[0]).toMatchObject({ text: "answer+", waitingForStream: false });
    expect(folded.messages[0]?.parts).toEqual([
      { id: "text-1", kind: "text", text: "answer+", state: "completed" },
    ]);
  });

  it("keeps text and tool parts in item order while streaming", () => {
    let view: ConversationView = {
      lastSeq: 0,
      activeTurnId: "turn-1",
      activeMessageId: "run-1",
      messages: [{ id: "run-1", role: "assistant", text: "", status: "streaming", parts: [] }],
    };
    view = overlayLiveFrame(view, live({ type: "text-delta", partId: "text-1", delta: "先" }));
    view = foldConversationFrame(view, frame(1, toolCallItem()));
    view = foldConversationFrame(view, frame(2, toolResultItem()));
    view = overlayLiveFrame(view, live({ type: "text-delta", partId: "text-2", delta: "后" }));

    expect(view.messages[0]?.parts?.map((part) => part.kind)).toEqual(["text", "tool", "text"]);
    expect(view.messages[0]?.text).toBe("先后");
    expect(view.messages[0]?.parts?.[1]).toMatchObject({ state: "completed", output: "content" });
  });

  it("ignores a tool result whose tool call never arrived", () => {
    const folded = foldConversationFrame(streamingView(), frame(2, toolResultItem("tool-9")));

    expect(folded.messages[0]?.parts ?? []).toEqual([]);
  });

  it("settles a running tool part when the turn fails", () => {
    const view: ConversationView = {
      lastSeq: 1,
      activeTurnId: "turn-1",
      activeMessageId: "run-1",
      messages: [
        {
          id: "run-1",
          role: "assistant",
          text: "",
          status: "streaming",
          parts: [
            {
              id: "tool-1",
              kind: "tool",
              toolCallId: "tool-1",
              toolName: "Read",
              state: "running",
            },
          ],
        },
      ],
    };
    const finished = foldConversationFrame(view, frame(2, turnEndItem("failed")));

    expect(finished.messages[0]?.parts?.[0]).toMatchObject({ state: "failed" });
    expect(finished.activeTurnId).toBeUndefined();
  });

  it.each([
    ["complete", "complete"],
    ["failed", "failed"],
    ["interrupted", "interrupted"],
  ] as const)("maps the %s turn-end item to %s message status", (itemStatus, messageStatus) => {
    const finished = foldConversationFrame(streamingView(), frame(2, turnEndItem(itemStatus)));

    expect(finished.activeMessageId).toBeUndefined();
    expect(finished.messages[0]).toMatchObject({ status: messageStatus, thinking: false });
  });

  it("takes the turn error text from the turn-end item", () => {
    const failed = foldConversationFrame(
      streamingView(),
      frame(2, turnEndItem("failed", { errorText: "Cannot connect to API" })),
    );
    expect(failed.error).toBe("Cannot connect to API");
    expect(failed.messages[0]).toMatchObject({
      id: "run-1",
      status: "failed",
      errorText: "Cannot connect to API",
    });

    const recovered = foldConversationFrame(failed, frame(3, turnEndItem("complete")));
    expect(recovered.error).toBeUndefined();
    expect(recovered.messages[0]?.errorText).toBeUndefined();
  });

  it("keeps the failure text until the next user message arrives", () => {
    const failed = foldConversationFrame(
      streamingView(),
      frame(2, turnEndItem("failed", { errorText: "Insufficient balance" })),
    );
    expect(failed.error).toBe("Insufficient balance");

    const next = foldConversationFrame(
      failed,
      frame(3, {
        itemId: "user-2",
        status: "complete",
        createdAt: AT,
        turnId: "turn-2",
        payload: { kind: "user", text: "继续", images: [] },
      }),
    );
    expect(next.error).toBeUndefined();
  });

  it("clears a failed retry when the turn settles", () => {
    const view: ConversationView = {
      ...streamingView(),
      retryMessageId: "run-1",
      retry: { kind: "rate-limit", attempt: 5, maxRetries: 5 },
    };
    const finished = foldConversationFrame(
      view,
      frame(2, turnEndItem("failed", { errorText: "Cannot connect to API" })),
    );
    expect(finished.retry).toBeUndefined();
    expect(finished.retryMessageId).toBeUndefined();
    expect(finished.error).toBe("Cannot connect to API");
  });

  it("clears a retry record when the turn completes successfully", () => {
    const view: ConversationView = {
      ...streamingView(),
      retryMessageId: "run-1",
      retry: { kind: "rate-limit", attempt: 1, maxRetries: 5 },
    };
    const finished = foldConversationFrame(view, frame(2, turnEndItem("complete")));
    expect(finished.retry).toBeUndefined();
    expect(finished.retryMessageId).toBeUndefined();
    expect(finished.messages[0]?.status).toBe("complete");
  });

  it("ignores a replayed frame seq", () => {
    const view: ConversationView = { lastSeq: 5, messages: [] };
    expect(foldConversationFrame(view, frame(5, textItem("重复")))).toBe(view);
  });
});
