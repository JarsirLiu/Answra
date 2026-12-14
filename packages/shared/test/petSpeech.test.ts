import { describe, expect, it } from "vitest";
import {
  isPetSpeechDraft,
  PET_SPEECH_SIZE,
  PET_WINDOW_SIZE,
  petWindowSize,
} from "../src/channels/pet";

const draft = {
  actorId: "conversation.general",
  text: "好的",
  tone: "reply",
  final: false,
} as const;

describe("pet speech contract", () => {
  it("accepts a well-formed draft", () => {
    expect(isPetSpeechDraft(draft)).toBe(true);
  });

  it("rejects empty text, unknown tones and a non-boolean final flag", () => {
    expect(isPetSpeechDraft({ ...draft, text: "" })).toBe(false);
    expect(isPetSpeechDraft({ ...draft, tone: "shout" })).toBe(false);
    expect(isPetSpeechDraft({ ...draft, final: "no" })).toBe(false);
    expect(isPetSpeechDraft({ ...draft, actorId: "" })).toBe(false);
    expect(isPetSpeechDraft(null)).toBe(false);
  });

  it("derives the speech window size from the layout instead of hardcoding", () => {
    expect(petWindowSize("single")).toEqual(PET_WINDOW_SIZE);
    expect(petWindowSize("single", { speech: true })).toEqual(PET_SPEECH_SIZE);
    expect(petWindowSize("office", { speech: true })).toEqual(petWindowSize("office"));
    expect(PET_SPEECH_SIZE.width).toBeGreaterThan(PET_WINDOW_SIZE.width);
    expect(PET_SPEECH_SIZE.height).toBeGreaterThan(PET_WINDOW_SIZE.height);
  });
});
