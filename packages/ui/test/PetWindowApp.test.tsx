import type {
  DesktopBridge,
  PetActorDelta,
  PetActorView,
  PetScene,
  PetSpeech,
} from "@answra/shared";
import { PET_SPEECH_HOLD_MS } from "@answra/shared";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PetWindowApp } from "../src/pet/PetWindowApp";

function actor(state: PetActorView["state"], revision: number): PetActorView {
  return {
    actorId: "conversation.general",
    mode: "conversation",
    label: "通用助手",
    state,
    conversationCount: 1,
    revision,
  };
}

function scene(state: PetActorView["state"], revision: number): PetScene {
  return {
    layout: "single",
    primaryActorId: "conversation.general",
    actors: [actor(state, revision)],
  };
}

function createBridge() {
  let sceneListener: ((scene: PetScene) => void) | undefined;
  let actorListener: ((delta: PetActorDelta) => void) | undefined;
  let speechListener: ((speech: PetSpeech) => void) | undefined;
  const bridge = {
    onPetScene: vi.fn((next: (scene: PetScene) => void) => {
      sceneListener = next;
      return () => {
        sceneListener = undefined;
      };
    }),
    onPetActor: vi.fn((next: (delta: PetActorDelta) => void) => {
      actorListener = next;
      return () => {
        actorListener = undefined;
      };
    }),
    onPetSpeech: vi.fn((next: (speech: PetSpeech) => void) => {
      speechListener = next;
      return () => {
        speechListener = undefined;
      };
    }),
    requestPetState: vi.fn(),
    setPetPassthrough: vi.fn(),
    sendPetAction: vi.fn(),
  } as unknown as DesktopBridge;

  return {
    bridge,
    pushScene(state: PetActorView["state"], revision: number) {
      act(() => sceneListener?.(scene(state, revision)));
    },
    pushActor(state: PetActorView["state"], revision: number) {
      act(() => actorListener?.({ actorId: "conversation.general", view: actor(state, revision) }));
    },
    pushSpeech(speech: PetSpeech) {
      act(() => speechListener?.(speech));
    },
  };
}

describe("PetWindowApp", () => {
  afterEach(() => vi.useRealTimers());

  it("requests the current scene and starts in passthrough mode", () => {
    const { bridge } = createBridge();
    render(<PetWindowApp bridge={bridge} />);

    expect(bridge.requestPetState).toHaveBeenCalledOnce();
    expect(bridge.setPetPassthrough).toHaveBeenCalledWith(true);
  });

  it("renders the pushed state label and ignores stale per-actor revisions", () => {
    const harness = createBridge();
    render(<PetWindowApp bridge={harness.bridge} />);

    harness.pushScene("thinking", 2);
    expect(screen.getByRole("button", { name: /思考中/ })).toBeInTheDocument();

    harness.pushActor("working", 1);
    expect(screen.getByRole("button", { name: /思考中/ })).toBeInTheDocument();

    harness.pushActor("working", 3);
    expect(screen.getByRole("button", { name: /处理中/ })).toBeInTheDocument();
  });

  it("forwards focus and menu actions with the primary actor", () => {
    const harness = createBridge();
    render(<PetWindowApp bridge={harness.bridge} />);
    harness.pushScene("replying", 1);

    fireEvent.click(screen.getByRole("button", { name: "打开对话" }));
    expect(harness.bridge.sendPetAction).toHaveBeenCalledWith({
      type: "focus",
      actorId: "conversation.general",
    });

    fireEvent.contextMenu(screen.getByRole("button", { name: /回复中/ }));
    expect(harness.bridge.sendPetAction).toHaveBeenCalledWith({
      type: "menu",
      actorId: "conversation.general",
    });
    expect(harness.bridge.sendPetAction).toHaveBeenCalledTimes(2);
  });

  it("never turns a double click into a screenshot", () => {
    const harness = createBridge();
    render(<PetWindowApp bridge={harness.bridge} />);
    harness.pushScene("idle", 1);
    const badge = screen.getByRole("button", { name: "打开对话" });
    const chip = screen.getByRole("button", { name: /待机/ });

    // 真实双击会先派发两次 click 再派发 dblclick。
    fireEvent.click(badge);
    fireEvent.click(badge);
    fireEvent.doubleClick(badge);
    fireEvent.click(chip);
    fireEvent.doubleClick(chip);

    expect(harness.bridge.sendPetAction).not.toHaveBeenCalledWith({ type: "capture" });
    expect(harness.bridge.sendPetAction).toHaveBeenCalledTimes(3);
    for (const index of [1, 2, 3]) {
      expect(harness.bridge.sendPetAction).toHaveBeenNthCalledWith(index, {
        type: "focus",
        actorId: "conversation.general",
      });
    }
  });

  it("only releases passthrough when the pointer is over a hit area", () => {
    const harness = createBridge();
    render(<PetWindowApp bridge={harness.bridge} />);
    const hit = screen.getByRole("button", { name: /待机/ }).closest("[data-pet-hit]");
    const elementFromPoint = vi.fn(() => null as unknown as Element);
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: elementFromPoint,
    });
    document.dispatchEvent(new MouseEvent("pointermove", { clientX: 12, clientY: 12 }));
    expect(harness.bridge.setPetPassthrough).toHaveBeenLastCalledWith(true);

    elementFromPoint.mockReturnValue(hit as Element);
    document.dispatchEvent(new MouseEvent("pointermove", { clientX: 12, clientY: 12 }));
    expect(harness.bridge.setPetPassthrough).toHaveBeenLastCalledWith(false);
  });

  it("shows only the primary actor's speech, drops stale revisions and clears after the hold", () => {
    vi.useFakeTimers();
    const harness = createBridge();
    render(<PetWindowApp bridge={harness.bridge} />);
    harness.pushScene("replying", 1);

    harness.pushSpeech({
      actorId: "answer.screenshot",
      text: "答题的旁白",
      tone: "reply",
      final: true,
      revision: 1,
    });
    expect(screen.queryByText("答题的旁白")).toBeNull();

    harness.pushSpeech({
      actorId: "conversation.general",
      text: "好的",
      tone: "reply",
      final: true,
      revision: 1,
    });
    expect(screen.getByText("好的")).toBeInTheDocument();

    harness.pushSpeech({
      actorId: "conversation.general",
      text: "更新的回复",
      tone: "reply",
      final: true,
      revision: 3,
    });
    harness.pushSpeech({
      actorId: "conversation.general",
      text: "乱序的旧回复",
      tone: "reply",
      final: true,
      revision: 2,
    });
    expect(screen.getByText("更新的回复")).toBeInTheDocument();
    expect(screen.queryByText("乱序的旧回复")).toBeNull();

    act(() => vi.advanceTimersByTime(PET_SPEECH_HOLD_MS));
    expect(screen.queryByText("更新的回复")).toBeNull();
  });
});
