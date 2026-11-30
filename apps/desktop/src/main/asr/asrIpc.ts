/**
 * ASR IPC：设置读写与显式 reveal Key。转录本身走 agent worker，不经过 renderer。
 * 频道与载荷类型来自 `@answra/shared`；这里是唯一校验入口。
 */
import { AsrChannels, type AsrSettingsPatch, isAsrProviderId } from "@answra/shared";
import { type IpcMainInvokeEvent, ipcMain } from "electron";
import { getWindow, isWindowFromSender } from "../window";
import type { AsrSettingsStore } from "./asrSettingsStore";

export interface AsrIpcHandle {
  dispose(): void;
}

export function registerAsrIpc(settings: AsrSettingsStore): AsrIpcHandle {
  ipcMain.handle(AsrChannels.GetSettings, async (event) => {
    assertCaller(event);
    return settings.view();
  });

  ipcMain.handle(AsrChannels.SaveSettings, async (event, payload: unknown) => {
    assertCaller(event);
    if (!isSettingsPatch(payload)) throw new Error("ASR 设置无效");
    return settings.save(payload);
  });

  ipcMain.handle(AsrChannels.RevealApiKey, async (event, payload: unknown) => {
    assertCaller(event);
    if (!isProviderPayload(payload)) throw new Error("ASR provider 无效");
    return { apiKey: await settings.revealApiKey(payload.providerId) };
  });

  return {
    dispose(): void {
      ipcMain.removeHandler(AsrChannels.GetSettings);
      ipcMain.removeHandler(AsrChannels.SaveSettings);
      ipcMain.removeHandler(AsrChannels.RevealApiKey);
    },
  };
}

function assertCaller(event: IpcMainInvokeEvent): void {
  if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用方");
}

function isSettingsPatch(value: unknown): value is AsrSettingsPatch {
  if (!isRecord(value)) return false;
  return value.provider === undefined || value.provider === null || isRecord(value.provider);
}

function isProviderPayload(value: unknown): value is { providerId: string } {
  return (
    isRecord(value) && typeof value.providerId === "string" && isAsrProviderId(value.providerId)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
