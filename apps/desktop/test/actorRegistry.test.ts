import { describe, expect, it } from "vitest";
import { createActorRegistry } from "../src/main/pet/actorRegistry";

const base = {
  actorId: "conversation.general",
  mode: "conversation" as const,
  label: "对话",
  conversationId: "active-chat-conversation",
};

describe("actor registry", () => {
  it("counts conversations and aggregates the dominant state per actor", () => {
    const registry = createActorRegistry();
    const first = registry.report({ ...base, state: "thinking" });
    expect(first).toMatchObject({ conversationCount: 1, revision: 1, state: "thinking" });

    const second = registry.report({
      ...base,
      conversationId: "second-conversation",
      state: "working",
    });
    expect(second).toMatchObject({ conversationCount: 2, revision: 2, state: "working" });

    const third = registry.report({
      ...base,
      conversationId: "second-conversation",
      state: "idle",
    });
    expect(third).toMatchObject({ conversationCount: 2, revision: 3, state: "thinking" });
  });

  it("keeps occupancy when a report omits the conversation id", () => {
    const registry = createActorRegistry();
    registry.report({ ...base, state: "working" });
    const idle = registry.report({ ...base, conversationId: undefined, state: "idle" });
    expect(idle).toMatchObject({ conversationCount: 1, state: "working" });
    expect(registry.conversationIds(base.actorId)).toEqual([base.conversationId]);
  });

  it("releases one conversation without removing the workstation", () => {
    const registry = createActorRegistry();
    registry.report({ ...base, state: "working" });
    registry.report({ ...base, conversationId: "second", state: "thinking" });

    const delta = registry.release({ actorId: base.actorId, conversationId: "second" });
    expect(delta?.view).toMatchObject({ conversationCount: 1, state: "working", revision: 3 });
    expect(registry.has(base.actorId)).toBe(true);

    expect(registry.release({ actorId: base.actorId, conversationId: "missing" })).toBeUndefined();
  });

  it("removes the workstation only when the release has no conversation id", () => {
    const registry = createActorRegistry();
    registry.report(base);
    expect(registry.release({ actorId: base.actorId })).toEqual({
      actorId: base.actorId,
      view: null,
    });
    expect(registry.has(base.actorId)).toBe(false);
    expect(registry.release({ actorId: base.actorId })).toBeUndefined();
  });
});
