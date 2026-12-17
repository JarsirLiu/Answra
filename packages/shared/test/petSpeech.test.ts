import { describe, expect, it } from "vitest";
import {
  isPetSpeechDraft,
  PET_ENTRY_FAN_WIDTH,
  PET_OFFICE_SIZE,
  PET_WINDOW_SIZE,
  petEntryFanHitRect,
  petEntryFanLayout,
  petSpeechLayout,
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

  it("derives the fixed pet window size from the layout alone", () => {
    expect(petWindowSize("single")).toEqual(PET_WINDOW_SIZE);
    expect(petWindowSize("office")).toEqual(PET_OFFICE_SIZE);
  });

  it("clamps the overlay fan and bubble into the work area without moving the pet", () => {
    const area = { x: 0, width: 800 };
    expect(petEntryFanLayout(336, area)).toEqual({ shiftX: 0 });
    expect(petEntryFanLayout(0, area)).toEqual({ shiftX: 57 });
    expect(petEntryFanLayout(672, area)).toEqual({ shiftX: -57 });
    expect(petEntryFanLayout(640, area)).toEqual({ shiftX: -25 });
    expect(petSpeechLayout(0, area)).toEqual({ shiftX: 66 });
    expect(petSpeechLayout(672, area)).toEqual({ shiftX: -66 });
    expect(petSpeechLayout(1330, { x: 0, width: 1475 })).toEqual({ shiftX: -49 });
  });

  it("derives the overlay fan hit rect from the same geometry as the CSS", () => {
    expect(petEntryFanHitRect(0, 0, 0)).toEqual({ x: -49, y: -22, width: 226, height: 56 });
    expect(petEntryFanHitRect(100, 50, 0)).toEqual({ x: 51, y: 28, width: 226, height: 56 });
    expect(petEntryFanHitRect(100, 50, -63)).toEqual({ x: -12, y: 28, width: 226, height: 56 });
    expect(petEntryFanHitRect(0, 0, 0).width).toBe(PET_ENTRY_FAN_WIDTH);
  });
});
