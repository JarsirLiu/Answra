import { describe, expect, it } from "vitest";
import {
  chatComposerPhase,
  interviewComposerPhase,
  resolveComposerActions,
  withComposerContent,
} from "../src/components/panels/composerAction";

describe("resolveComposerActions", () => {
  it("keeps unavailable input read-only with a disabled non-busy submit", () => {
    expect(resolveComposerActions({ kind: "unavailable" })).toEqual({
      editorDisabled: true,
      submit: { disabled: true, busy: false },
    });
  });

  it("enables submit only when idle input has content", () => {
    expect(resolveComposerActions({ kind: "idle", hasContent: false })).toEqual({
      editorDisabled: false,
      submit: { disabled: true, busy: false },
    });
    expect(resolveComposerActions({ kind: "idle", hasContent: true })).toEqual({
      editorDisabled: false,
      submit: { disabled: false, busy: false },
    });
  });

  it("shows only a primary stop while responding without content", () => {
    expect(resolveComposerActions({ kind: "responding", hasContent: false })).toEqual({
      editorDisabled: false,
      stop: true,
    });
  });

  it("hands the single button over to send while responding with content", () => {
    expect(resolveComposerActions({ kind: "responding", hasContent: true })).toEqual({
      editorDisabled: false,
      submit: { disabled: false, busy: false },
      stop: true,
    });
  });

  it("exposes cancellable chat submission as a primary stop with editable input", () => {
    expect(
      resolveComposerActions({ kind: "submitting", cancellable: true, hasContent: true }),
    ).toEqual({
      editorDisabled: false,
      stop: true,
    });
    expect(
      resolveComposerActions({ kind: "submitting", cancellable: true, hasContent: false }),
    ).toEqual({
      editorDisabled: false,
      stop: true,
    });
  });

  it("locks input and shows a busy submit while submission cannot be cancelled", () => {
    expect(
      resolveComposerActions({ kind: "submitting", cancellable: false, hasContent: true }),
    ).toEqual({
      editorDisabled: true,
      submit: { disabled: true, busy: true },
    });
  });
});

describe("composer phase mapping", () => {
  it("attaches content presence to editable phases", () => {
    expect(withComposerContent({ kind: "idle" }, true)).toEqual({ kind: "idle", hasContent: true });
    expect(withComposerContent({ kind: "responding" }, false)).toEqual({
      kind: "responding",
      hasContent: false,
    });
    expect(withComposerContent({ kind: "submitting", cancellable: true }, true)).toEqual({
      kind: "submitting",
      cancellable: true,
      hasContent: true,
    });
    expect(withComposerContent({ kind: "unavailable" }, false)).toEqual({ kind: "unavailable" });
  });

  it("maps chat facts with pending submission before active turn", () => {
    expect(chatComposerPhase({ sendPending: true, activeTurnId: "turn-1" })).toEqual({
      kind: "submitting",
      cancellable: true,
    });
    expect(chatComposerPhase({ sendPending: false, activeTurnId: "turn-1" })).toEqual({
      kind: "responding",
    });
    expect(chatComposerPhase({ sendPending: false })).toEqual({ kind: "idle" });
  });

  it("maps interview facts without treating a whole-turn wait as IPC submission", () => {
    expect(
      interviewComposerPhase({ opening: true, sendPending: true, activeTurnId: "turn-1" }),
    ).toEqual({ kind: "unavailable" });
    expect(
      interviewComposerPhase({ opening: false, sendPending: true, activeTurnId: "turn-1" }),
    ).toEqual({ kind: "responding" });
    expect(interviewComposerPhase({ opening: false, sendPending: true })).toEqual({
      kind: "submitting",
      cancellable: false,
    });
    expect(interviewComposerPhase({ opening: false, sendPending: false })).toEqual({
      kind: "idle",
    });
  });
});
