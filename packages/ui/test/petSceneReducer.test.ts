import type { PetActorView, PetScene } from "@answra/shared";
import { describe, expect, it } from "vitest";
import { initialPetSceneState, reducePetScene } from "../src/pet/sceneReducer";

const chat: PetActorView = {
  actorId: "conversation.general",
  mode: "conversation",
  label: "对话",
  state: "idle",
  conversationCount: 1,
  revision: 1,
};

const scene: PetScene = {
  layout: "single",
  primaryActorId: chat.actorId,
  actors: [chat],
};

describe("pet scene reducer", () => {
  it("replaces the whole map on a full scene and rebuilds revisions", () => {
    const state = reducePetScene(initialPetSceneState({ ...scene, actors: [] }), {
      type: "scene",
      scene,
    });
    expect(state.scene.actors).toEqual([chat]);
    expect(state.revisions[chat.actorId]).toBe(1);
  });

  it("drops deltas that are not newer than the known revision", () => {
    const state = initialPetSceneState(scene);
    expect(
      reducePetScene(state, {
        type: "actor",
        delta: { actorId: chat.actorId, view: { ...chat, state: "working", revision: 1 } },
      }),
    ).toBe(state);
    expect(
      reducePetScene(state, {
        type: "actor",
        delta: { actorId: chat.actorId, view: { ...chat, state: "working", revision: 0 } },
      }),
    ).toBe(state);
  });

  it("applies a newer delta and ignores a removal for an unknown actor", () => {
    const state = reducePetScene(initialPetSceneState(scene), {
      type: "actor",
      delta: { actorId: chat.actorId, view: { ...chat, state: "working", revision: 2 } },
    });
    expect(state.scene.actors[0]).toMatchObject({ state: "working", revision: 2 });
    expect(state.revisions[chat.actorId]).toBe(2);

    expect(
      reducePetScene(state, { type: "actor", delta: { actorId: "missing", view: null } }),
    ).toBe(state);
  });

  it("removes a known actor and lets the scene fall back to the next primary", () => {
    const answer: PetActorView = {
      actorId: "answer.screenshot",
      mode: "exam",
      label: "答题",
      state: "idle",
      conversationCount: 0,
      revision: 1,
    };
    const both = reducePetScene(initialPetSceneState(scene), {
      type: "scene",
      scene: { ...scene, actors: [chat, answer] },
    });
    const removed = reducePetScene(both, {
      type: "actor",
      delta: { actorId: chat.actorId, view: null },
    });
    expect(removed.scene.actors.map((actor) => actor.actorId)).toEqual([answer.actorId]);
    expect(removed.scene.primaryActorId).toBe(answer.actorId);
    expect(removed.revisions[chat.actorId]).toBeUndefined();
  });
});
