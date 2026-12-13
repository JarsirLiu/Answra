import { type ModelCatalogView, ModelChannels, type ModelSettingsView } from "@answra/shared";
import { ipcMain } from "electron";
import { getWindow, isWindowFromSender } from "../window";

/** 模型设置侧的只读/写入面，由 `ModelRouter` 实现。 */
export interface ModelSettingsPort {
  getView(): Promise<ModelSettingsView>;
  save(input: unknown): Promise<ModelSettingsView>;
  activateSaved(input: unknown): Promise<ModelSettingsView>;
  clear(): Promise<ModelSettingsView>;
  revealApiKey(): Promise<string | null>;
  /** 读取当前端点 `/models` 的模型 ID 列表；不修改任何设置。 */
  listModels(input: unknown): Promise<ModelCatalogView>;
}

/** 模型设置 IPC：与对话、语音等域平级，频道使用 `answra:model:*`。 */
export function registerModelIpc(modelSettings: ModelSettingsPort): void {
  ipcMain.handle(ModelChannels.GetConfig, async (event) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用方");
    return modelSettings.getView();
  });
  ipcMain.handle(ModelChannels.Configure, (event, settings: unknown) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用方");
    return modelSettings.save(settings);
  });
  ipcMain.handle(ModelChannels.ActivateSaved, (event, target: unknown) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用方");
    return modelSettings.activateSaved(target);
  });
  ipcMain.handle(ModelChannels.GetApiKey, async (event) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用方");
    return { apiKey: await modelSettings.revealApiKey() };
  });
  ipcMain.handle(ModelChannels.ClearConfig, (event) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用方");
    return modelSettings.clear();
  });
  ipcMain.handle(ModelChannels.ListModels, (event, request: unknown) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用方");
    return modelSettings.listModels(request);
  });
}
