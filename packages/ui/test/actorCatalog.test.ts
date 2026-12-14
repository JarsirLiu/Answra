import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACTOR_IDS,
  DEFAULT_ACTOR_BY_MODE,
  declareActor,
  getActorSnapshot,
  resetActorCatalog,
  subscribeActors,
  withdrawActor,
} from "../src/session/actorCatalog";

describe("actor catalog", () => {
  afterEach(resetActorCatalog);

  it("declares, updates and withdraws an actor", () => {
    declareActor({
      actorId: ACTOR_IDS.chat,
      mode: "conversation",
      conversationId: "active-chat-conversation",
    });
    expect(getActorSnapshot()[ACTOR_IDS.chat]).toMatchObject({
      mode: "conversation",
      conversationId: "active-chat-conversation",
    });

    declareActor({ actorId: ACTOR_IDS.chat, mode: "conversation", conversationId: "next" });
    expect(getActorSnapshot()[ACTOR_IDS.chat]).toMatchObject({ conversationId: "next" });

    withdrawActor(ACTOR_IDS.chat);
    expect(getActorSnapshot()[ACTOR_IDS.chat]).toBeUndefined();
  });

  it("does not notify for an identical declaration", () => {
    const listener = vi.fn();
    subscribeActors(listener);
    const declaration = { actorId: ACTOR_IDS.answer, mode: "exam" as const };
    declareActor(declaration);
    declareActor(declaration);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("keeps one default workstation per mode", () => {
    expect(DEFAULT_ACTOR_BY_MODE).toEqual({
      conversation: ACTOR_IDS.chat,
      exam: ACTOR_IDS.answer,
      interview: ACTOR_IDS.interview,
    });
  });
});
