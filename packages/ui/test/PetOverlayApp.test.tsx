import type { PetOverlayView } from "@answra/shared";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PetOverlayApp } from "../src/pet/PetOverlayApp";
import { createPetWindowHarness } from "./support/petWindowHarness";

const entriesView: PetOverlayView = {
  speech: undefined,
  entriesOpen: true,
  contentShiftX: 0,
};

describe("PetOverlayApp", () => {
  it("requests the current view and renders nothing until main pushes one", () => {
    const harness = createPetWindowHarness();
    render(<PetOverlayApp bridge={harness.bridge} />);

    expect(harness.bridge.requestPetOverlayState).toHaveBeenCalledOnce();
    expect(harness.bridge.onPetOverlayView).toHaveBeenCalledOnce();
    expect(document.querySelector(".pet-entry")).toBeNull();
    expect(document.querySelector(".pet-bubble")).toBeNull();
  });

  it("renders the five feature entries in product order and forwards their actions", () => {
    const harness = createPetWindowHarness();
    render(<PetOverlayApp bridge={harness.bridge} />);
    harness.pushOverlayView(entriesView);

    expect(
      Array.from(document.querySelectorAll(".pet-entry-label"), (node) => node.textContent),
    ).toEqual(["对话", "答题", "面试", "浏览器", "设置"]);
    expect(document.querySelectorAll(".pet-entry")).toHaveLength(5);

    fireEvent.click(screen.getByRole("button", { name: "对话" }));
    expect(harness.bridge.sendPetOverlayAction).toHaveBeenCalledWith({ type: "chat" });
    fireEvent.click(screen.getByRole("button", { name: "答题" }));
    expect(harness.bridge.sendPetOverlayAction).toHaveBeenLastCalledWith({ type: "capture" });
    expect(harness.bridge.sendPetAction).not.toHaveBeenCalled();
  });

  it("shows the bubble and applies the edge shift from the same view", () => {
    const harness = createPetWindowHarness();
    render(<PetOverlayApp bridge={harness.bridge} />);
    harness.pushOverlayView({
      speech: {
        actorId: "conversation.general",
        text: "好的",
        tone: "reply",
        final: true,
        revision: 1,
      },
      entriesOpen: false,
      contentShiftX: -49,
    });

    expect(screen.getByText("好的")).toBeInTheDocument();
    const root = document.querySelector<HTMLElement>(".pet-overlay-root");
    if (root === null) throw new Error("缺少浮层根节点");
    expect(root.style.getPropertyValue("--pet-shift-x")).toBe("-49px");
    expect(root.dataset.entriesOpen).toBeUndefined();
  });

  it("clears content when main pushes an empty view", () => {
    const harness = createPetWindowHarness();
    render(<PetOverlayApp bridge={harness.bridge} />);
    harness.pushOverlayView(entriesView);
    expect(document.querySelectorAll(".pet-entry")).toHaveLength(5);

    harness.pushOverlayView({ speech: undefined, entriesOpen: false, contentShiftX: 0 });
    expect(document.querySelector(".pet-entry")).toBeNull();
  });

  it("asks main to dismiss on Escape", () => {
    const harness = createPetWindowHarness();
    render(<PetOverlayApp bridge={harness.bridge} />);

    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    });
    expect(harness.bridge.dismissPetOverlay).not.toHaveBeenCalled();

    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(harness.bridge.dismissPetOverlay).toHaveBeenCalledOnce();
  });
});
