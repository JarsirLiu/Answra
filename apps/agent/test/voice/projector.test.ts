import { describe, expect, it } from "vitest";
import { speechAbort, speechClose, speechDelta, speechFinal } from "../../src/voice/projector";

describe("speechDelta", () => {
  it("keeps each text delta as a non-final intent with an explicit sequence", () => {
    expect(speechDelta("conversation-1", "message-1", 3, "你好。")).toEqual({
      conversationId: "conversation-1",
      messageId: "message-1",
      sequence: 3,
      delta: "你好。",
      final: false,
    });
  });
});

describe("speechFinal", () => {
  it("closes the stream without appending any text", () => {
    expect(speechFinal("conversation-1", "message-1", 4)).toEqual({
      conversationId: "conversation-1",
      messageId: "message-1",
      sequence: 4,
      delta: "",
      final: true,
    });
  });
});

describe("speechAbort", () => {
  it("closes the stream with aborted so the host drops the buffered tail", () => {
    expect(speechAbort("conversation-1", "message-1", 5)).toEqual({
      conversationId: "conversation-1",
      messageId: "message-1",
      sequence: 5,
      delta: "",
      final: true,
      aborted: true,
    });
  });
});

describe("speechClose", () => {
  it("flushes only a completed turn", () => {
    expect(speechClose("conversation-1", "message-1", 6, "completed")).toEqual(
      speechFinal("conversation-1", "message-1", 6),
    );
    expect(speechClose("conversation-1", "message-1", 6, "aborted")).toEqual(
      speechAbort("conversation-1", "message-1", 6),
    );
    expect(speechClose("conversation-1", "message-1", 6, "failed")).toEqual(
      speechAbort("conversation-1", "message-1", 6),
    );
  });
});
