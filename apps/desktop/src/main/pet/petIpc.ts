import {
  isPetAction,
  isPetActorReport,
  isPetReleaseRequest,
  isPetSceneIntent,
  isPetSpeechDraft,
  PetChannels,
} from "@answra/shared";
import { ipcMain } from "electron";
import {
  dismissPetOverlay,
  getPetSettings,
  getWindow,
  handlePetAction,
  handlePetOverlayReady,
  handlePetReady,
  isPetOverlayFromSender,
  isPetWindowFromSender,
  isWindowFromSender,
  relayPetSpeech,
  releasePetActor,
  reportPetActor,
  setPetDragging,
  setPetEnabled,
  setPetPassthrough,
  setPetSceneIntent,
} from "../window";

/** 桌宠 IPC：主窗口只能上报工位/场景意图/开关，pet 窗口只能上报白名单动作与穿透开关。 */
export function registerPetIpc(): void {
  ipcMain.on(PetChannels.Report, (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event) || !isPetActorReport(payload)) return;
    reportPetActor(payload);
  });

  ipcMain.on(PetChannels.Release, (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event) || !isPetReleaseRequest(payload)) return;
    releasePetActor(payload);
  });

  ipcMain.on(PetChannels.SceneIntent, (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event) || !isPetSceneIntent(payload)) return;
    setPetSceneIntent(payload);
  });

  ipcMain.on(PetChannels.Speak, (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event) || !isPetSpeechDraft(payload)) return;
    relayPetSpeech(payload);
  });

  ipcMain.on(PetChannels.Ready, (event) => {
    if (!isPetWindowFromSender(event)) return;
    handlePetReady();
  });

  ipcMain.on(PetChannels.Action, (event, action: unknown) => {
    if (!isPetWindowFromSender(event) || !isPetAction(action)) return;
    handlePetAction(action);
  });

  ipcMain.on(PetChannels.OverlayReady, (event) => {
    if (!isPetOverlayFromSender(event)) return;
    handlePetOverlayReady();
  });

  ipcMain.on(PetChannels.OverlayAction, (event, action: unknown) => {
    if (!isPetOverlayFromSender(event) || !isPetAction(action)) return;
    handlePetAction(action);
  });

  ipcMain.on(PetChannels.OverlayDismiss, (event) => {
    if (!isPetOverlayFromSender(event) && !isPetWindowFromSender(event)) return;
    dismissPetOverlay();
  });

  ipcMain.on(PetChannels.SetPassthrough, (event, payload: unknown) => {
    if (!isPetWindowFromSender(event) || !isIgnoreRequest(payload)) return;
    setPetPassthrough(payload.ignore);
  });

  ipcMain.on(PetChannels.Drag, (event, payload: unknown) => {
    if (!isPetWindowFromSender(event) || !isDragRequest(payload)) return;
    setPetDragging(payload.active);
  });

  ipcMain.handle(PetChannels.GetSettings, (event) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用");
    return getPetSettings();
  });

  ipcMain.handle(PetChannels.SetEnabled, (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event) || !isEnabledRequest(payload)) {
      throw new Error("非法调用");
    }
    return setPetEnabled(payload.enabled);
  });
}

function isEnabledRequest(payload: unknown): payload is { enabled: boolean } {
  return (
    typeof payload === "object" &&
    payload !== null &&
    "enabled" in payload &&
    typeof payload.enabled === "boolean"
  );
}

function isIgnoreRequest(payload: unknown): payload is { ignore: boolean } {
  return (
    typeof payload === "object" &&
    payload !== null &&
    "ignore" in payload &&
    typeof payload.ignore === "boolean"
  );
}

function isDragRequest(payload: unknown): payload is { active: boolean } {
  return (
    typeof payload === "object" &&
    payload !== null &&
    "active" in payload &&
    typeof payload.active === "boolean"
  );
}
