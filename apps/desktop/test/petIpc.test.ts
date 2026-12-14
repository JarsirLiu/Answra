import { beforeEach, describe, expect, it, vi } from "vitest";

const shared = vi.hoisted(() => ({
  handlers: {} as Record<string, (...args: unknown[]) => unknown>,
  getPetSettings: vi.fn(() => ({ enabled: true })),
  setPetEnabled: vi.fn((enabled: boolean) => ({ enabled })),
  publishPetState: vi.fn(),
  handlePetReady: vi.fn(),
  handlePetAction: vi.fn(),
  setPetPassthrough: vi.fn(),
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
  getPetSettings: shared.getPetSettings,
  setPetEnabled: shared.setPetEnabled,
  publishPetState: shared.publishPetState,
  handlePetReady: shared.handlePetReady,
  handlePetAction: shared.handlePetAction,
  setPetPassthrough: shared.setPetPassthrough,
}));

import { PetChannels } from "@answra/shared";
import { registerPetIpc } from "../src/main/pet/petIpc";

describe("pet IPC", () => {
  beforeEach(() => {
    shared.handlers = {};
    shared.publishPetState.mockClear();
    shared.handlePetReady.mockClear();
    shared.handlePetAction.mockClear();
    shared.setPetPassthrough.mockClear();
    registerPetIpc();
  });

  it("accepts state reports only from the main renderer and only for known states", () => {
    shared.handlers[PetChannels.Publish]({ sender: "main" }, "working");
    expect(shared.publishPetState).toHaveBeenCalledWith("working");

    shared.handlers[PetChannels.Publish]({ sender: "pet" }, "idle");
    shared.handlers[PetChannels.Publish]({ sender: "main" }, "busy");
    expect(shared.publishPetState).toHaveBeenCalledTimes(1);
  });

  it("answers readiness and actions only from the pet renderer", () => {
    shared.handlers[PetChannels.Ready]({ sender: "main" });
    shared.handlers[PetChannels.Ready]({ sender: "pet" });
    expect(shared.handlePetReady).toHaveBeenCalledOnce();

    shared.handlers[PetChannels.Action]({ sender: "main" }, { type: "open" });
    shared.handlers[PetChannels.Action]({ sender: "pet" }, { type: "quit" });
    shared.handlers[PetChannels.Action]({ sender: "pet" }, { type: "capture" });
    expect(shared.handlePetAction).toHaveBeenCalledOnce();
    expect(shared.handlePetAction).toHaveBeenCalledWith({ type: "capture" });
  });

  it("forwards passthrough changes only as booleans from the pet renderer", () => {
    shared.handlers[PetChannels.SetPassthrough]({ sender: "pet" }, { ignore: false });
    shared.handlers[PetChannels.SetPassthrough]({ sender: "pet" }, { ignore: "no" });
    shared.handlers[PetChannels.SetPassthrough]({ sender: "main" }, { ignore: true });
    expect(shared.setPetPassthrough).toHaveBeenCalledOnce();
    expect(shared.setPetPassthrough).toHaveBeenCalledWith(false);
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
