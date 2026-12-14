import { describe, expect, it, vi } from "vitest";
import { createPetSpeechRelay } from "../src/main/pet/petSpeechRelay";

const draft = {
  actorId: "conversation.general",
  text: "好的",
  tone: "reply" as const,
  final: false,
};

describe("pet speech relay", () => {
  it("stamps a monotonic revision per actor", () => {
    const forward = vi.fn();
    const relay = createPetSpeechRelay(forward);

    expect(relay.relay(draft).revision).toBe(1);
    expect(relay.relay({ ...draft, text: "好的，继续" }).revision).toBe(2);
    expect(relay.relay({ ...draft, actorId: "interview.rehearsal" }).revision).toBe(1);
    expect(relay.relay(draft).revision).toBe(3);

    expect(forward).toHaveBeenCalledTimes(4);
    expect(forward).toHaveBeenLastCalledWith(
      expect.objectContaining({ revision: 3, text: "好的" }),
    );
  });

  it("forwards the draft unchanged apart from the revision", () => {
    const forward = vi.fn();
    const relay = createPetSpeechRelay(forward);
    const speech = relay.relay({ ...draft, final: true, tone: "error" });
    expect(speech).toEqual({ ...draft, final: true, tone: "error", revision: 1 });
    expect(forward).toHaveBeenCalledWith(speech);
  });
});
