import type { PetLayout } from "@answra/shared";
import type { BrowserWindow, MenuItemConstructorOptions } from "electron";
import { Menu } from "electron";

export interface PetMenuHandlers {
  /** 是否有可打开的工位；没有工位时「打开对话」置灰。 */
  hasTarget: boolean;
  /** 当前布局；办公室视图勾选状态直接来自它，菜单不自己记状态。 */
  layout: PetLayout;
  onFocus: () => void;
  onCapture: () => void;
  onSettings: () => void;
  onLayoutChange: (layout: PetLayout) => void;
  onDisable: () => void;
  onQuit: () => void;
}

/**
 * 桌宠右键菜单：只把用户意图转成回调，不读注册表、不读会话标题。
 * 多会话展开留在阶段④，这里仍是单目标入口。
 */
export function buildPetMenuTemplate(handlers: PetMenuHandlers): MenuItemConstructorOptions[] {
  return [
    { label: "打开对话", enabled: handlers.hasTarget, click: handlers.onFocus },
    {
      label: "办公室视图",
      type: "checkbox",
      checked: handlers.layout === "office",
      click: (item) => handlers.onLayoutChange(item.checked ? "office" : "single"),
    },
    { label: "截图提问", click: handlers.onCapture },
    { label: "设置", click: handlers.onSettings },
    { type: "separator" },
    { label: "隐藏桌宠", click: handlers.onDisable },
    { label: "退出 Answra", click: handlers.onQuit },
  ];
}

export function showPetMenu(window: BrowserWindow, handlers: PetMenuHandlers): void {
  Menu.buildFromTemplate(buildPetMenuTemplate(handlers)).popup({ window });
}
