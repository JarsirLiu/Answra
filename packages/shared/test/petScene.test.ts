import { describe, expect, it } from "vitest";
import type { PetActorView } from "../src/channels/pet";
import { applyPetActorDelta, buildPetScene } from "../src/pet/scene";

function actor(
  overrides: Partial<PetActorView> & Pick<PetActorView, "actorId" | "mode">,
): PetActorView {
  return {
    label: overrides.actorId,
    state: "idle",
    conversationCount: 0,
    revision: 1,
    ...overrides,
  };
}

describe("pet scene", () => {
  const chat = actor({ actorId: "conversation.general", mode: "conversation" });
  const answer = actor({ actorId: "answer.screenshot", mode: "exam" });
  const interview = actor({ actorId: "interview.rehearsal", mode: "interview" });

  it("sorts by mode then actor id and keeps the requested primary", () => {
    const scene = buildPetScene([interview, chat, answer], {
      layout: "office",
      primaryActorId: interview.actorId,
    });
    expect(scene.actors.map((item) => item.actorId)).toEqual([
      chat.actorId,
      answer.actorId,
      interview.actorId,
    ]);
    expect(scene.primaryActorId).toBe(interview.actorId);
  });

  it("falls back deterministically when the requested primary is gone", () => {
    const scene = buildPetScene([interview], {
      layout: "single",
      primaryActorId: "missing.actor",
    });
    expect(scene.primaryActorId).toBe(interview.actorId);

    expect(buildPetScene([], { layout: "single", primaryActorId: "missing.actor" })).toEqual({
      layout: "single",
      primaryActorId: "",
      actors: [],
    });
  });

  it("applies updates, additions and removals without changing the primary", () => {
    const initial = buildPetScene([chat], {
      layout: "single",
      primaryActorId: chat.actorId,
    });
    const updated = applyPetActorDelta(initial, {
      actorId: chat.actorId,
      view: { ...chat, state: "working", revision: 2 },
    });
    expect(updated.actors[0]).toMatchObject({ state: "working", revision: 2 });
    expect(updated.primaryActorId).toBe(chat.actorId);

    const added = applyPetActorDelta(updated, { actorId: answer.actorId, view: answer });
    expect(added.actors.map((item) => item.actorId)).toEqual([chat.actorId, answer.actorId]);

    const removed = applyPetActorDelta(added, { actorId: chat.actorId, view: null });
    expect(removed.actors.map((item) => item.actorId)).toEqual([answer.actorId]);
    expect(removed.primaryActorId).toBe(answer.actorId);
  });
});
