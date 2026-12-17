import { describe, expect, it } from "vitest";
import {
  advanceFrameStability,
  frameFingerprint,
  initialFrameStability,
  isFrameSequenceStable,
} from "../../src/main/computer/observationPolicy";

describe("observation policy", () => {
  it("hashes screenshot payloads deterministically and counts only consecutive stable frames", () => {
    const first = frameFingerprint("frame-a");
    const second = frameFingerprint("frame-b");
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(first).not.toBe(second);

    let state = initialFrameStability();
    state = advanceFrameStability(state, first);
    expect(state).toEqual({ previousFingerprint: first, matchingFrames: 1 });
    state = advanceFrameStability(state, second);
    expect(state).toEqual({ previousFingerprint: second, matchingFrames: 1 });
    state = advanceFrameStability(state, second);
    expect(state.matchingFrames).toBe(2);
    expect(isFrameSequenceStable(state, 2)).toBe(true);
    expect(isFrameSequenceStable(state, 3)).toBe(false);
  });

  it("treats required stable frames below one as at least one", () => {
    const state = advanceFrameStability(initialFrameStability(), "same");
    expect(isFrameSequenceStable(state, 0)).toBe(true);
  });
});
