import { beforeEach, describe, expect, it, vi } from "vitest";

const shared = vi.hoisted(() => ({
  handlers: {} as Record<string, (...args: unknown[]) => unknown>,
  getPetSettings: vi.fn(() => ({ enabled: true })),
  setPetEnabled: vi.fn((enabled: boolean) => ({ enabled })),
  reportPetActor: vi.fn(),
  releasePetActor: vi.fn(),
  setPetSceneIntent: vi.fn(),
  relayPetSpeech: vi.fn(),
  handlePetReady: vi.fn(),
  handlePetOverlayReady: vi.fn(),
  handlePetAction: vi.fn(),
  dismissPetOverlay: vi.fn(),
  setPetPassthrough: vi.fn(),
  setPetDragging: vi.fn(),
}));

vi.mock("electron", () => ({
  ipcMain: {
    on: (channel: string, listener: (...args: unknown[]) => unknown) => {
      shared.handlers[channel] = listener;
    },
    handle: (channel: string, listener: (...args: unknown[]) => unknown) => {
      shared.handlers[channel] = listener;
    },
  },
}));

vi.mock("../src/main/window", () => ({
  getWindow: () => ({ webContents: { id: "main" } }),
  isWindowFromSender: (_window: unknown, event: { sender: string }) => event.sender === "main",
  isPetWindowFromSender: (event: { sender: string }) => event.sender === "pet",
  isPetOverlayFromSender: (event: { sender: string }) => event.sender === "overlay",
  handlePetOverlayReady: shared.handlePetOverlayReady,
  dismissPetOverlay: shared.dismissPetOverlay,
  getPetSettings: shared.getPetSettings,
  setPetEnabled: shared.setPetEnabled,
  reportPetActor: shared.reportPetActor,
  releasePetActor: shared.releasePetActor,
  setPetSceneIntent: shared.setPetSceneIntent,
  relayPetSpeech: shared.relayPetSpeech,
  handlePetReady: shared.handlePetReady,
  handlePetAction: shared.handlePetAction,
  setPetPassthrough: shared.setPetPassthrough,
  setPetDragging: shared.setPetDragging,
}));

import { PetChannels } from "@answra/shared";
import { registerPetIpc } from "../src/main/pet/petIpc";

const report = {
  actorId: "conversation.general",
  mode: "conversation" as const,
  label: "对话",
  conversationId: "active-chat-conversation",
  state: "working" as const,
};

describe("pet IPC", () => {
  beforeEach(() => {
    shared.handlers = {};
    shared.reportPetActor.mockClear();
    shared.releasePetActor.mockClear();
    shared.setPetSceneIntent.mockClear();
    shared.relayPetSpeech.mockClear();
    shared.handlePetReady.mockClear();
    shared.handlePetOverlayReady.mockClear();
    shared.handlePetAction.mockClear();
    shared.dismissPetOverlay.mockClear();
    shared.setPetPassthrough.mockClear();
    shared.setPetDragging.mockClear();
    registerPetIpc();
  });

  it("accepts actor reports only from the main renderer and only with a valid shape", () => {
    shared.handlers[PetChannels.Report]({ sender: "main" }, report);
    expect(shared.reportPetActor).toHaveBeenCalledWith(report);

    shared.handlers[PetChannels.Report]({ sender: "pet" }, report);
    shared.handlers[PetChannels.Report]({ sender: "main" }, { ...report, state: "busy" });
    shared.handlers[PetChannels.Report]({ sender: "main" }, "idle");
    expect(shared.reportPetActor).toHaveBeenCalledTimes(1);
  });

  it("accepts releases and scene intents only from the main renderer", () => {
    shared.handlers[PetChannels.Release](
      { sender: "main" },
      {
        actorId: "conversation.general",
      },
    );
    shared.handlers[PetChannels.Release](
      { sender: "pet" },
      {
        actorId: "conversation.general",
      },
    );
    expect(shared.releasePetActor).toHaveBeenCalledTimes(1);

    shared.handlers[PetChannels.SceneIntent](
      { sender: "main" },
      {
        primaryActorId: "conversation.general",
      },
    );
    shared.handlers[PetChannels.SceneIntent]({ sender: "main" }, { primaryActorId: "" });
    expect(shared.setPetSceneIntent).toHaveBeenCalledTimes(1);
    expect(shared.setPetSceneIntent).toHaveBeenCalledWith({
      primaryActorId: "conversation.general",
    });
  });

  it("relays speech drafts only from the main renderer and only with valid text", () => {
    const speech = {
      actorId: "conversation.general",
      text: "好的",
      tone: "reply" as const,
      final: false,
    };
    shared.handlers[PetChannels.Speak]({ sender: "main" }, speech);
    expect(shared.relayPetSpeech).toHaveBeenCalledWith(speech);

    shared.handlers[PetChannels.Speak]({ sender: "pet" }, speech);
    shared.handlers[PetChannels.Speak]({ sender: "main" }, { ...speech, text: "" });
    shared.handlers[PetChannels.Speak]({ sender: "main" }, { ...speech, tone: "shout" });
    expect(shared.relayPetSpeech).toHaveBeenCalledTimes(1);
  });

  it("answers readiness and actions only from the pet renderer", () => {
    shared.handlers[PetChannels.Ready]({ sender: "main" });
    shared.handlers[PetChannels.Ready]({ sender: "pet" });
    expect(shared.handlePetReady).toHaveBeenCalledOnce();

    shared.handlers[PetChannels.Action]({ sender: "main" }, { type: "focus" });
    shared.handlers[PetChannels.Action]({ sender: "pet" }, { type: "quit" });
    shared.handlers[PetChannels.Action]({ sender: "pet" }, { type: "capture" });
    shared.handlers[PetChannels.Action]({ sender: "pet" }, { type: "focus", actorId: "" });
    expect(shared.handlePetAction).toHaveBeenCalledOnce();
    expect(shared.handlePetAction).toHaveBeenCalledWith({ type: "capture" });
  });

  it("answers overlay readiness and actions only from the overlay renderer", () => {
    shared.handlers[PetChannels.OverlayReady]({ sender: "pet" });
    shared.handlers[PetChannels.OverlayReady]({ sender: "overlay" });
    expect(shared.handlePetOverlayReady).toHaveBeenCalledOnce();

    shared.handlePetAction.mockClear();
    shared.handlers[PetChannels.OverlayAction]({ sender: "pet" }, { type: "chat" });
    shared.handlers[PetChannels.OverlayAction]({ sender: "overlay" }, { type: "quit" });
    shared.handlers[PetChannels.OverlayAction]({ sender: "overlay" }, { type: "browser" });
    expect(shared.handlePetAction).toHaveBeenCalledOnce();
    expect(shared.handlePetAction).toHaveBeenCalledWith({ type: "browser" });
  });

  it("forwards passthrough changes only as booleans from the pet renderer", () => {
    shared.handlers[PetChannels.SetPassthrough]({ sender: "pet" }, { ignore: false });
    shared.handlers[PetChannels.SetPassthrough]({ sender: "pet" }, { ignore: "no" });
    shared.handlers[PetChannels.SetPassthrough]({ sender: "main" }, { ignore: true });
    expect(shared.setPetPassthrough).toHaveBeenCalledOnce();
    expect(shared.setPetPassthrough).toHaveBeenCalledWith(false);
  });

  it("forwards drag start/end only as booleans from the pet renderer", () => {
    shared.handlers[PetChannels.Drag]({ sender: "pet" }, { active: true });
    shared.handlers[PetChannels.Drag]({ sender: "pet" }, { active: false });
    shared.handlers[PetChannels.Drag]({ sender: "pet" }, { active: "yes" });
    shared.handlers[PetChannels.Drag]({ sender: "overlay" }, { active: true });
    expect(shared.setPetDragging).toHaveBeenCalledTimes(2);
    expect(shared.setPetDragging).toHaveBeenNthCalledWith(1, true);
    expect(shared.setPetDragging).toHaveBeenNthCalledWith(2, false);
  });

  it("accepts an overlay dismiss only from the two pet-owned windows", () => {
    shared.handlers[PetChannels.OverlayDismiss]({ sender: "overlay" });
    shared.handlers[PetChannels.OverlayDismiss]({ sender: "pet" });
    shared.handlers[PetChannels.OverlayDismiss]({ sender: "main" });
    expect(shared.dismissPetOverlay).toHaveBeenCalledTimes(2);
  });

  it("exposes settings only to the main renderer", () => {
    expect(shared.handlers[PetChannels.GetSettings]({ sender: "main" })).toEqual({ enabled: true });
    expect(() => shared.handlers[PetChannels.GetSettings]({ sender: "pet" })).toThrow("非法调用");

    expect(shared.handlers[PetChannels.SetEnabled]({ sender: "main" }, { enabled: false })).toEqual(
      {
        enabled: false,
      },
    );
    expect(shared.setPetEnabled).toHaveBeenCalledWith(false);
    expect(() =>
      shared.handlers[PetChannels.SetEnabled]({ sender: "main" }, { enabled: "yes" }),
    ).toThrow("非法调用");
    expect(() =>
      shared.handlers[PetChannels.SetEnabled]({ sender: "pet" }, { enabled: true }),
    ).toThrow("非法调用");
  });
});
