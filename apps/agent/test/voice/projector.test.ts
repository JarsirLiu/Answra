import { describe, expect, it } from "vitest";
import {
  SpeechProjector,
  speechAbort,
  speechClose,
  speechDelta,
  speechFinal,
} from "../../src/voice/projector";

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

describe("SpeechProjector abort", () => {
  function createProjector() {
    const intents: ReturnType<typeof speechFinal>[] = [];
    const stops: string[] = [];
    const projector = new SpeechProjector({
      resolveSurface: () => "rehearsal",
      noteBargeEpoch: () => 1,
      emit: (intent) => intents.push(intent),
      emitStop: (conversationId) => stops.push(conversationId),
    });
    return { projector, intents, stops };
  }

  it("stops the conversation even after the reply text was finalized", () => {
    const { projector, intents, stops } = createProjector();
    projector.open("conversation-1", "message-1");
    projector.onAssistantReply("conversation-1", "message-1");

    projector.abort("conversation-1");

    // 文本已收口，投影里没有开放流；仍必须按会话停掉在合成或播放的音频。
    expect(stops).toEqual(["conversation-1"]);
    expect(intents.map((intent) => intent.aborted === true)).toEqual([false]);
  });

  it("mutes an open stream and stops the conversation when the user speaks", () => {
    const { projector, intents, stops } = createProjector();
    projector.open("conversation-1", "message-1");

    projector.abort("conversation-1");

    expect(stops).toEqual(["conversation-1"]);
    expect(intents.at(-1)).toMatchObject({
      conversationId: "conversation-1",
      messageId: "message-1",
      aborted: true,
    });
  });
});
