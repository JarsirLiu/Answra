import type { DesktopBridge, PetAction } from "@answra/shared";
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type PetFocusHandlers, usePetFocus } from "../src/app/usePetFocus";
import { declareActor, resetActorCatalog } from "../src/session/actorCatalog";

function createHarness() {
  let listener: ((action: PetAction) => void) | undefined;
  const bridge = {
    onPetAction: vi.fn((next: (action: PetAction) => void) => {
      listener = next;
      return () => {
        listener = undefined;
      };
    }),
  } as unknown as DesktopBridge;

  const handlers: PetFocusHandlers = {
    mode: "conversation",
    openPanel: vi.fn(),
    triggerScreenshot: vi.fn(),
    openChat: vi.fn(),
    openInterview: vi.fn(),
    openBrowser: vi.fn(),
    selectConversation: vi.fn(),
  };

  function Probe() {
    usePetFocus(bridge, handlers);
    return null;
  }

  render(<Probe />);

  return {
    handlers,
    push(action: PetAction) {
      act(() => listener?.(action));
    },
  };
}

describe("usePetFocus", () => {
  beforeEach(resetActorCatalog);

  it("switches to the interview mode before opening the interview panel", () => {
    const harness = createHarness();

    harness.push({ type: "interview" });

    expect(harness.handlers.openInterview).toHaveBeenCalledOnce();
    expect(harness.handlers.openPanel).not.toHaveBeenCalled();
  });

  it("switches back to the conversation mode for the chat entry", () => {
    const harness = createHarness();

    harness.push({ type: "chat" });

    expect(harness.handlers.openChat).toHaveBeenCalledOnce();
    expect(harness.handlers.openPanel).not.toHaveBeenCalled();
  });

  it("routes a focused interview actor through the same mode switch", () => {
    declareActor({ actorId: "interview.rehearsal", mode: "interview" });
    const harness = createHarness();

    harness.push({ type: "focus", actorId: "interview.rehearsal" });

    expect(harness.handlers.openInterview).toHaveBeenCalledOnce();
    expect(harness.handlers.openChat).not.toHaveBeenCalled();
  });

  it("keeps screenshot, browser and settings on their dedicated entries", () => {
    const harness = createHarness();

    harness.push({ type: "capture" });
    harness.push({ type: "browser" });
    harness.push({ type: "settings" });

    expect(harness.handlers.triggerScreenshot).toHaveBeenCalledOnce();
    expect(harness.handlers.openBrowser).toHaveBeenCalledOnce();
    expect(harness.handlers.openPanel).toHaveBeenCalledWith("settings");
    expect(harness.handlers.openChat).not.toHaveBeenCalled();
    expect(harness.handlers.openInterview).not.toHaveBeenCalled();
  });
});
