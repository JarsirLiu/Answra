import type { DesktopBridge, PetState, PetWindowState } from "@answra/shared";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PetWindowApp } from "../src/pet/PetWindowApp";

function createBridge() {
  let listener: ((state: PetWindowState) => void) | undefined;
  const bridge = {
    fitContent: vi.fn(),
    close: vi.fn(),
    onPetState: vi.fn((next: (state: PetWindowState) => void) => {
      listener = next;
      return () => {
        listener = undefined;
      };
    }),
    requestPetState: vi.fn(),
    setPetPassthrough: vi.fn(),
    sendPetAction: vi.fn(),
  } as unknown as DesktopBridge;

  return {
    bridge,
    push(state: PetState, revision: number) {
      act(() => listener?.({ view: { state, revision } }));
    },
  };
}

describe("PetWindowApp", () => {
  afterEach(() => vi.useRealTimers());

  it("requests the current state and starts in passthrough mode", () => {
    const { bridge } = createBridge();
    render(<PetWindowApp bridge={bridge} />);

    expect(bridge.requestPetState).toHaveBeenCalledOnce();
    expect(bridge.setPetPassthrough).toHaveBeenCalledWith(true);
  });

  it("renders the pushed state label and ignores stale revisions", () => {
    const harness = createBridge();
    render(<PetWindowApp bridge={harness.bridge} />);

    harness.push("thinking", 2);
    expect(screen.getByRole("button", { name: /思考中/ })).toBeInTheDocument();

    harness.push("working", 1);
    expect(screen.getByRole("button", { name: /思考中/ })).toBeInTheDocument();

    harness.push("working", 3);
    expect(screen.getByRole("button", { name: /处理中/ })).toBeInTheDocument();
  });

  it("forwards whitelist actions from the badge and the state chip", () => {
    vi.useFakeTimers();
    const harness = createBridge();
    render(<PetWindowApp bridge={harness.bridge} />);
    harness.push("replying", 1);

    fireEvent.click(screen.getByRole("button", { name: "打开对话" }));
    expect(harness.bridge.sendPetAction).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(250));
    expect(harness.bridge.sendPetAction).toHaveBeenCalledWith({ type: "open" });

    fireEvent.doubleClick(screen.getByRole("button", { name: /回复中/ }));
    expect(harness.bridge.sendPetAction).toHaveBeenCalledWith({ type: "capture" });

    fireEvent.contextMenu(screen.getByRole("button", { name: /回复中/ }));
    expect(harness.bridge.sendPetAction).toHaveBeenCalledWith({ type: "menu" });
    expect(harness.bridge.sendPetAction).toHaveBeenCalledTimes(3);
  });

  it("cancels the delayed open when a double click turns into capture", () => {
    vi.useFakeTimers();
    const harness = createBridge();
    render(<PetWindowApp bridge={harness.bridge} />);
    const chip = screen.getByRole("button", { name: /待机/ });

    fireEvent.click(chip);
    fireEvent.doubleClick(chip);
    act(() => vi.advanceTimersByTime(250));

    expect(harness.bridge.sendPetAction).toHaveBeenCalledOnce();
    expect(harness.bridge.sendPetAction).toHaveBeenCalledWith({ type: "capture" });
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
});
