import type { DesktopBridge, PetAction, PetSettings } from "@answra/shared";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FloatingBarApp } from "../src/app/FloatingBarApp";
import { createConversationBridge, resetFloatingBarTestState } from "./support/floatingBarHarness";

function createPetBridge() {
  let settingsListener: ((settings: PetSettings) => void) | undefined;
  let actionListener: ((action: PetAction) => void) | undefined;
  const bridge = {
    ...createConversationBridge(),
    getPetSettings: vi.fn(async () => ({ enabled: true })),
    setPetEnabled: vi.fn(async (enabled: boolean) => ({ enabled })),
    onPetSettings: vi.fn((listener: (settings: PetSettings) => void) => {
      settingsListener = listener;
      return () => {
        settingsListener = undefined;
      };
    }),
    reportPetActor: vi.fn(),
    releasePetActor: vi.fn(),
    setPetSceneIntent: vi.fn(),
    onPetAction: vi.fn((listener: (action: PetAction) => void) => {
      actionListener = listener;
      return () => {
        actionListener = undefined;
      };
    }),
    startRegionCapture: vi.fn(async () => ({ ok: false as const, reason: "cancelled" as const })),
    openBrowserWindow: vi.fn(async () => ({ opened: true })),
  } as unknown as DesktopBridge;

  return {
    bridge,
    pushSettings(settings: PetSettings) {
      act(() => settingsListener?.(settings));
    },
    pushAction(action: PetAction) {
      act(() => actionListener?.(action));
    },
  };
}

describe("floating bar pet integration", () => {
  beforeEach(resetFloatingBarTestState);

  it("publishes a default idle workstation once the pet is enabled", async () => {
    const harness = createPetBridge();
    render(<FloatingBarApp bridge={harness.bridge} />);

    await waitFor(() =>
      expect(harness.bridge.reportPetActor).toHaveBeenCalledWith({
        actorId: "conversation.general",
        mode: "conversation",
        label: "对话",
        conversationId: "active-chat-conversation",
        state: "idle",
      }),
    );
    expect(harness.bridge.setPetSceneIntent).toHaveBeenCalledWith({
      primaryActorId: "conversation.general",
    });
  });

  it("routes pet actions to the existing panels and capture entry", async () => {
    const harness = createPetBridge();
    render(<FloatingBarApp bridge={harness.bridge} />);
    await waitFor(() => expect(harness.bridge.onPetAction).toHaveBeenCalled());

    harness.pushAction({ type: "capture" });
    expect(harness.bridge.startRegionCapture).toHaveBeenCalled();

    harness.pushAction({ type: "chat" });
    expect(await screen.findByRole("heading", { name: "AI 对话" })).toBeInTheDocument();
    expect(document.querySelector(".mode-picker-trigger")?.textContent).toContain("对话");

    // 面试入口必须切到面试模式再开面板，否则 active 为 false 会落到占位页。
    harness.pushAction({ type: "interview" });
    expect(await screen.findByRole("region", { name: "面试分身" })).toBeInTheDocument();
    expect(document.querySelector(".mode-picker-trigger")?.textContent).toContain("面试");

    harness.pushAction({ type: "browser" });
    expect(harness.bridge.openBrowserWindow).toHaveBeenCalledOnce();

    // focus 未指定 actor 时继承当前模式；先回到对话模式再验证它落到对话面板。
    harness.pushAction({ type: "chat" });
    harness.pushAction({ type: "focus" });
    expect(await screen.findByRole("heading", { name: "AI 对话" })).toBeInTheDocument();

    harness.pushAction({ type: "settings" });
    expect(await screen.findByRole("tab", { name: "设置" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("mirrors tray-side setting changes into the settings switch", async () => {
    const harness = createPetBridge();
    render(<FloatingBarApp bridge={harness.bridge} />);

    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
    const toggle = await screen.findByRole("checkbox", { name: "显示桌面形象" });
    expect(toggle).toBeChecked();

    harness.pushSettings({ enabled: false });
    await waitFor(() => expect(toggle).not.toBeChecked());
  });
});
