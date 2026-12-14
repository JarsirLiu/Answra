import { afterEach, describe, expect, it, vi } from "vitest";
import { publishSpeech, resetSpeechFacts, subscribeSpeech } from "../src/session/speechFacts";

const draft = {
  actorId: "conversation.general",
  text: "你好",
  tone: "reply",
  final: false,
} as const;

describe("speech facts", () => {
  afterEach(resetSpeechFacts);

  it("forwards drafts to every subscriber and stops after unsubscribe", () => {
    const first = vi.fn();
    const second = vi.fn();
    const unsubscribeFirst = subscribeSpeech(first);
    subscribeSpeech(second);

    publishSpeech(draft);
    expect(first).toHaveBeenCalledWith(draft);
    expect(second).toHaveBeenCalledWith(draft);

    unsubscribeFirst();
    publishSpeech({ ...draft, text: "再一条" });
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledTimes(2);
  });

  it("does not retain history for late subscribers", () => {
    publishSpeech(draft);
    const late = vi.fn();
    subscribeSpeech(late);
    expect(late).not.toHaveBeenCalled();
  });
});
