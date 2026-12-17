import { describe, expect, it } from "vitest";
import { isPetAction } from "../src/channels/pet";

describe("pet action contract", () => {
  it("accepts the feature entry intents plus focus/menu/entries/layout actions", () => {
    for (const action of [
      { type: "entries" },
      { type: "capture" },
      { type: "chat" },
      { type: "interview" },
      { type: "browser" },
      { type: "settings" },
      { type: "layout", layout: "office" },
      { type: "focus", actorId: "conversation.general" },
      { type: "menu" },
    ]) {
      expect(isPetAction(action), JSON.stringify(action)).toBe(true);
    }
  });

  it("rejects unknown action types and malformed payloads", () => {
    expect(isPetAction({ type: "quit" })).toBe(false);
    expect(isPetAction({ type: "layout", layout: "grid" })).toBe(false);
    expect(isPetAction({ type: "focus", actorId: "" })).toBe(false);
    expect(isPetAction(null)).toBe(false);
  });
});
