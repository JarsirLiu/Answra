import type { PetSpeechDraft } from "@answra/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSpeechThrottle, PET_SPEECH_THROTTLE_MS } from "../src/pet/speechThrottle";

function draft(overrides: Partial<PetSpeechDraft> = {}): PetSpeechDraft {
  return {
    actorId: "conversation.general",
    text: "片段",
    tone: "reply",
    final: false,
    ...overrides,
  };
}

describe("speech throttle", () => {
  afterEach(() => vi.useRealTimers());

  it("merges streaming updates per actor into one trailing send", () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const throttle = createSpeechThrottle(send);

    throttle.push(draft({ text: "第一" }));
    throttle.push(draft({ text: "第一段" }));
    throttle.push(draft({ text: "第一段完成" }));
    expect(send).not.toHaveBeenCalled();

    vi.advanceTimersByTime(PET_SPEECH_THROTTLE_MS);
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ text: "第一段完成" }));
  });

  it("sends a final draft immediately and cancels the pending timer", () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const throttle = createSpeechThrottle(send);

    throttle.push(draft({ text: "正文" }));
    throttle.push(draft({ text: "正文收口", final: true }));
    expect(send).toHaveBeenCalledOnce();

    vi.advanceTimersByTime(PET_SPEECH_THROTTLE_MS);
    expect(send).toHaveBeenCalledOnce();
  });

  it("throttles each actor independently", () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const throttle = createSpeechThrottle(send);

    throttle.push(draft({ text: "聊天" }));
    throttle.push(draft({ actorId: "interview.rehearsal", text: "面试" }));
    vi.advanceTimersByTime(PET_SPEECH_THROTTLE_MS);

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.map(([value]) => value.text)).toEqual(["聊天", "面试"]);
  });

  it("drops pending text on dispose", () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const throttle = createSpeechThrottle(send);

    throttle.push(draft());
    throttle.dispose();
    vi.advanceTimersByTime(PET_SPEECH_THROTTLE_MS);
    expect(send).not.toHaveBeenCalled();
  });
});
