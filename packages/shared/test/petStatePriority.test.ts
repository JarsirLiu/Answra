import { describe, expect, it } from "vitest";
import { PET_STATES } from "../src/channels/pet";
import { dominantPetState, PET_STATE_PRIORITY } from "../src/pet/statePriority";

describe("pet state priority", () => {
  it("covers every declared state", () => {
    for (const state of PET_STATES) {
      expect(PET_STATE_PRIORITY[state]).toBeTypeOf("number");
    }
  });

  it("lets offline and error outrank live activity", () => {
    expect(dominantPetState(["working", "listening", "error"])).toBe("error");
    expect(dominantPetState(["offline", "error", "working"])).toBe("offline");
  });

  it("picks the highest active state and falls back to idle", () => {
    expect(dominantPetState(["thinking", "replying", "working"])).toBe("working");
    expect(dominantPetState(["waiting", "idle"])).toBe("waiting");
    expect(dominantPetState([])).toBe("idle");
  });
});
