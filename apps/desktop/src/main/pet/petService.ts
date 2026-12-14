import type { PetAction, PetSettings, PetState, PetView } from "@answra/shared";
import type { MenuItemConstructorOptions } from "electron";
import { app, Menu } from "electron";
import { createPetStateStore, type PetPosition } from "./petStateStore";
import { createPetWindowController, type PetWindowControllerHost } from "./petWindowController";

export interface PetServiceHost
  extends Omit<PetWindowControllerHost, "readPosition" | "writePosition"> {
  /** 把白名单动作转发回主窗口 renderer。 */
  forwardAction: (action: PetAction) => void;
  statePath: () => string;
  log?: (message: string, details?: unknown) => void;
}

/** 桌宠状态的唯一主进程入口：窗口、开关、动作与菜单；不 fold transcript。 */
export function createPetService(host: PetServiceHost) {
  const store = createPetStateStore(host.statePath);
  const log = host.log ?? ((message, details) => console.warn(message, details));
  const settingsListeners = new Set<(settings: PetSettings) => void>();
  let settings = store.read();
  let revision = 0;

  const controller = createPetWindowController({
    registerWindowSurface: host.registerWindowSurface,
    prepareWindowToShow: host.prepareWindowToShow,
    log,
    readPosition: () => store.read().position,
    writePosition: (position: PetPosition) => store.writePosition(position),
  });

  function getSettings(): PetSettings {
    return { enabled: settings.enabled };
  }

  function notifySettings(): void {
    const snapshot = getSettings();
    for (const listener of settingsListeners) listener(snapshot);
  }

  function setEnabled(enabled: boolean): PetSettings {
    if (settings.enabled === enabled) {
      controller.setEnabled(enabled);
      return getSettings();
    }
    settings = { enabled };
    store.writeEnabled(enabled);
    controller.setEnabled(enabled);
    notifySettings();
    return getSettings();
  }

  function publish(state: PetState): void {
    const view: PetView = { state, revision: ++revision };
    controller.setView(view);
  }

  function showMenu(): void {
    const window = controller.getWindow();
    if (!window || window.isDestroyed()) return;
    const template: MenuItemConstructorOptions[] = [
      { label: "打开对话", click: () => host.forwardAction({ type: "open" }) },
      { label: "截图提问", click: () => host.forwardAction({ type: "capture" }) },
      { label: "设置", click: () => host.forwardAction({ type: "settings" }) },
      { type: "separator" },
      { label: "隐藏桌宠", click: () => setEnabled(false) },
      { label: "退出 Answra", click: () => app.quit() },
    ];
    Menu.buildFromTemplate(template).popup({ window });
  }

  function handleAction(action: PetAction): void {
    if (action.type === "menu") {
      showMenu();
      return;
    }
    host.forwardAction(action);
  }

  function init(): void {
    controller.setEnabled(settings.enabled);
  }

  return {
    controller,
    getSettings,
    handleAction,
    init,
    publish,
    setEnabled,
    subscribeSettings(listener: (settings: PetSettings) => void): () => void {
      settingsListeners.add(listener);
      return () => settingsListeners.delete(listener);
    },
  };
}
