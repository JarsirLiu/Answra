import { describe, expect, it } from "vitest";
import { type VoiceSurface, voicePolicyFor } from "../../src/voice/policy";

describe("voice policy", () => {
  it("makes rehearsal and conversation interrupt on speech onset", () => {
    for (const surface of ["rehearsal", "conversation"] as const) {
      expect(voicePolicyFor(surface)).toMatchObject({
        autoReply: true,
        bargeIn: "onset",
        cancelReply: true,
        speakReplies: true,
        echoGate: true,
      });
    }
  });

  it("keeps assist on the settled path and never reads replies", () => {
    expect(voicePolicyFor("assist")).toMatchObject({
      autoReply: true,
      bargeIn: "settled",
      cancelReply: true,
      speakReplies: false,
      echoGate: false,
    });
  });

  it("keeps meeting from interrupting replies and lets intake speak like rehearsal", () => {
    expect(voicePolicyFor("meeting")).toMatchObject({
      autoReply: false,
      bargeIn: "off",
      cancelReply: false,
      speakReplies: false,
      echoGate: true,
    });
    expect(voicePolicyFor("intake")).toMatchObject({
      autoReply: true,
      bargeIn: "onset",
      cancelReply: true,
      speakReplies: true,
      echoGate: true,
    });
  });

  it("returns the same immutable policy instance for repeated lookups", () => {
    const surfaces: readonly VoiceSurface[] = [
      "rehearsal",
      "assist",
      "intake",
      "conversation",
      "meeting",
    ];
    for (const surface of surfaces) {
      expect(voicePolicyFor(surface)).toBe(voicePolicyFor(surface));
    }
  });
});
