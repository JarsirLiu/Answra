import { isPetAction, isPetState, PetChannels } from "@answra/shared";
import { ipcMain } from "electron";
import {
  getPetSettings,
  getWindow,
  handlePetAction,
  handlePetReady,
  isPetWindowFromSender,
  isWindowFromSender,
  publishPetState,
  setPetEnabled,
  setPetPassthrough,
} from "../window";

/** 桌宠 IPC：主窗口只能上报状态/开关，pet 窗口只能上报白名单动作与穿透开关。 */
export function registerPetIpc(): void {
  ipcMain.on(PetChannels.Publish, (event, state: unknown) => {
    if (!isWindowFromSender(getWindow(), event) || !isPetState(state)) return;
    publishPetState(state);
  });

  ipcMain.on(PetChannels.Ready, (event) => {
    if (!isPetWindowFromSender(event)) return;
    handlePetReady();
  });

  ipcMain.on(PetChannels.Action, (event, action: unknown) => {
    if (!isPetWindowFromSender(event) || !isPetAction(action)) return;
    handlePetAction(action);
  });

  ipcMain.on(PetChannels.SetPassthrough, (event, payload: unknown) => {
    if (!isPetWindowFromSender(event) || !isIgnoreRequest(payload)) return;
    setPetPassthrough(payload.ignore);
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
