/**
 * 原生 `WebContentsView` 的挂载与让位：谁显示、显示在哪。
 *
 * chrome 高度由渲染器测量后上报，这里只把合法 insets 应用到当前挂载的标签；
 * 不创建/销毁标签，也不判断加载状态。
 */
import { activeTabId } from "@answra/agent";
import type { BrowserChromeInsets } from "@answra/shared";
import type { BrowserWindow } from "electron";
import type { BrowserSessionState } from "./sessionState";
import type { TabEntry } from "./tabEntry";

export interface BrowserViewMount {
  /** 让当前 active 标签成为唯一挂载的 view；无 active 时只移除旧 view。 */
  mountActive(): void;
  unmount(entry: TabEntry): void;
  closeContents(entry: TabEntry): void;
  setContentBounds(bounds: { width: number; height: number }): void;
  setChromeInsets(insets: BrowserChromeInsets): void;
}

export function createBrowserViewMount(
  window: BrowserWindow,
  state: BrowserSessionState,
): BrowserViewMount {
  function applyBounds(): void {
    if (state.mountedTabId === undefined || window.isDestroyed()) return;
    const entry = state.entries.get(state.mountedTabId);
    if (!entry || entry.view.webContents.isDestroyed()) return;
    const { top, bottom, left, right } = state.chromeInsets;
    entry.view.setBounds({
      x: left,
      y: top,
      width: Math.max(0, state.contentBounds.width - left - right),
      height: Math.max(0, state.contentBounds.height - top - bottom),
    });
  }

  function mountActive(): void {
    if (state.disposed || window.isDestroyed()) return;
    const nextTabId = activeTabId(state.layout);
    if (nextTabId === state.mountedTabId) {
      applyBounds();
      return;
    }
    if (state.mountedTabId !== undefined) {
      const previous = state.entries.get(state.mountedTabId);
      if (previous) unmount(previous);
    }
    const next = nextTabId === undefined ? undefined : state.entries.get(nextTabId);
    if (!next || next.view.webContents.isDestroyed()) return;
    window.contentView.addChildView(next.view);
    state.mountedTabId = next.tabId;
    applyBounds();
  }

  function unmount(entry: TabEntry): void {
    if (state.mountedTabId !== entry.tabId) return;
    state.mountedTabId = undefined;
    if (window.isDestroyed()) return;
    try {
      window.contentView.removeChildView(entry.view);
    } catch {
      // 窗口或视图已销毁：移除没有补偿动作。
    }
  }

  function closeContents(entry: TabEntry): void {
    if (entry.view.webContents.isDestroyed()) return;
    entry.view.webContents.close();
  }

  function setContentBounds(bounds: { width: number; height: number }): void {
    state.contentBounds = { width: bounds.width, height: bounds.height };
    applyBounds();
  }

  function setChromeInsets(insets: BrowserChromeInsets): void {
    state.chromeInsets = {
      top: normalizeInset(insets.top),
      bottom: normalizeInset(insets.bottom),
      left: normalizeInset(insets.left),
      right: normalizeInset(insets.right),
    };
    applyBounds();
  }

  return { mountActive, unmount, closeContents, setContentBounds, setChromeInsets };
}

/**
 * 渲染器上报在 IPC 已按「有限、非负、上限」拒绝非法值；这里负责转成原生 view 能用的整数，
 * 并对 NaN 兜底为 0——避免任何路径把 NaN 交给 setBounds（资源防御，不是复述类型）。
 */
function normalizeInset(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}
