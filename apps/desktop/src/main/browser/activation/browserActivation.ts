/** 浏览器浮窗的首版入口：主进程全局快捷键，不占用 renderer 的发布功能位。 */
import { globalShortcut } from "electron";
import { openBrowserWindow } from "../../window";

const BROWSER_SHORTCUT = "CommandOrControl+Shift+B";

export function registerBrowserShortcut(): void {
  const registered = globalShortcut.register(BROWSER_SHORTCUT, () => {
    void openBrowserWindow();
  });
  if (!registered) console.warn("[browser] shortcut unavailable", BROWSER_SHORTCUT);
}

export function unregisterBrowserShortcut(): void {
  globalShortcut.unregister(BROWSER_SHORTCUT);
}
