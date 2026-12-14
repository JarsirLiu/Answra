import path from "node:path";
import { app, Menu, nativeImage, Tray } from "electron";

const TRAY_ICON_SIZE = 16;

export interface PetTrayHost {
  isEnabled: () => boolean;
  setEnabled: (enabled: boolean) => void;
  /** 订阅开关变化，用于刷新「显示/隐藏桌宠」菜单文案。 */
  subscribe: (listener: () => void) => () => void;
  openConversation: () => void;
  openSettings: () => void;
  openMainWindow: () => void;
  quit: () => void;
}

/** 运行时生成的托盘入口：只在桌宠首次启用后出现，之后保留恢复入口。 */
export function createPetTray(host: PetTrayHost) {
  const icon = loadTrayIcon();
  if (!icon) {
    console.warn("[pet] tray icon unavailable, skipping tray");
    return { dispose: () => undefined };
  }

  const tray = new Tray(icon);
  tray.setToolTip("Answra 桌面形象");

  function buildMenu(): Menu {
    return Menu.buildFromTemplate([
      { label: "打开对话", click: () => host.openConversation() },
      { label: "设置", click: () => host.openSettings() },
      { type: "separator" },
      {
        label: host.isEnabled() ? "隐藏桌宠" : "显示桌宠",
        click: () => host.setEnabled(!host.isEnabled()),
      },
      { type: "separator" },
      { label: "退出 Answra", click: () => host.quit() },
    ]);
  }

  function sync(): void {
    tray.setContextMenu(buildMenu());
  }

  const unsubscribe = host.subscribe(sync);
  sync();
  if (process.platform !== "darwin") tray.on("click", () => host.openMainWindow());

  return {
    dispose() {
      unsubscribe();
      tray.destroy();
    },
  };
}

/**
 * 开发态读仓库里的图标，打包态读 extraResources 落到 resourcesPath 的副本。
 * 图标缺失时返回 undefined，由调用方跳过托盘而不是创建一个不可见入口。
 */
function loadTrayIcon() {
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, "icon.png")
    : path.join(app.getAppPath(), "build", "icon.png");
  const image = nativeImage.createFromPath(iconPath);
  if (image.isEmpty()) return undefined;
  return image.resize({ width: TRAY_ICON_SIZE, height: TRAY_ICON_SIZE });
}
