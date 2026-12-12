import { describe, expect, it } from "vitest";
import { decideEchoGate, ECHO_DOMINANT_SCORE, NEAR_END_MIN_ENERGY } from "../../src/voice/echoGate";

describe("decideEchoGate", () => {
  it("keeps barge-in possible when the host reports no evidence yet", () => {
    expect(decideEchoGate(undefined)).toBe("interrupt");
  });

  it("suppresses a window that only contains the noise floor", () => {
    expect(
      decideEchoGate({
        echoScore: 0.1,
        micEnergy: NEAR_END_MIN_ENERGY / 2,
        noiseFloor: 0.0001,
      }),
    ).toBe("suppress");
  });

  it("suppresses a window below the noise-derived energy floor", () => {
    expect(
      decideEchoGate({
        echoScore: 0.2,
        micEnergy: 0.02,
        noiseFloor: 0.01,
      }),
    ).toBe("suppress");
  });

  it("suppresses a window the reference explains as self-echo", () => {
    expect(
      decideEchoGate({
        echoScore: ECHO_DOMINANT_SCORE,
        micEnergy: 0.08,
        noiseFloor: 0.002,
      }),
    ).toBe("suppress");
  });

  it("interrupts when near-end speech is louder than the floor and not echo", () => {
    expect(
      decideEchoGate({
        echoScore: ECHO_DOMINANT_SCORE / 2,
        micEnergy: 0.05,
        noiseFloor: 0.002,
      }),
    ).toBe("interrupt");
  });

  it("accepts a window exactly at the absolute near-end floor", () => {
    expect(
      decideEchoGate({
        echoScore: 0.1,
        micEnergy: NEAR_END_MIN_ENERGY,
        noiseFloor: 0.0005,
      }),
    ).toBe("interrupt");
  });
});
