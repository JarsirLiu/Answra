import { describe, expect, it } from "vitest";
import { resolvePetAction } from "../src/main/pet/petActionRouter";

const known = (actorId: string) => actorId === "conversation.general";

describe("pet action router", () => {
  it("forwards focus only when the actor is registered or the intent has no target", () => {
    expect(resolvePetAction({ type: "focus", actorId: "conversation.general" }, known)).toEqual({
      kind: "forward",
      action: { type: "focus", actorId: "conversation.general" },
    });
    expect(resolvePetAction({ type: "focus", actorId: "unknown" }, known)).toEqual({
      kind: "ignore",
    });
    expect(resolvePetAction({ type: "focus" }, known)).toEqual({
      kind: "forward",
      action: { type: "focus" },
    });
  });

  it("rejects an unknown menu target but keeps a scene-level menu", () => {
    expect(resolvePetAction({ type: "menu", actorId: "unknown" }, known)).toEqual({
      kind: "ignore",
    });
    expect(resolvePetAction({ type: "menu" }, known)).toEqual({ kind: "menu" });
    expect(resolvePetAction({ type: "menu", actorId: "conversation.general" }, known)).toEqual({
      kind: "menu",
      actorId: "conversation.general",
    });
  });

  it("routes capture/chat/interview/browser/settings and layout without touching the registry", () => {
    expect(resolvePetAction({ type: "entries" }, known)).toEqual({ kind: "entries" });
    expect(resolvePetAction({ type: "capture" }, known)).toMatchObject({ kind: "forward" });
    expect(resolvePetAction({ type: "chat" }, known)).toEqual({
      kind: "forward",
      action: { type: "chat" },
    });
    expect(resolvePetAction({ type: "interview" }, known)).toEqual({
      kind: "forward",
      action: { type: "interview" },
    });
    expect(resolvePetAction({ type: "browser" }, known)).toEqual({
      kind: "forward",
      action: { type: "browser" },
    });
    expect(resolvePetAction({ type: "settings" }, known)).toMatchObject({ kind: "forward" });
    expect(resolvePetAction({ type: "layout", layout: "office" }, known)).toEqual({
      kind: "layout",
      layout: "office",
    });
  });
});
