/**
 * 浏览器标签页会话：标签顺序 / 驻留 / 页面事实 / 只读快照的唯一 owner。
 *
 * 生命周期迁移调用 `@answra/agent` 的纯规则；单个标签的 webContents 事件在 `tabEntry`，
 * 原生 view 的挂载与让位在 `viewMount`，工具命令分发在 `toolCommands`。窗口壳
 * （全屏、renderer 就绪、推送）属于 controller。关闭最后一个标签只通知宿主隐藏窗口，
 * 不销毁会话。
 */
import {
  activateBrowserTab,
  activeTabId,
  addBrowserTab,
  buildBrowserPageSnapshot,
  closeBrowserTab,
  moveBrowserTab,
} from "@answra/agent";
import {
  BROWSER_CHROME_HEIGHT,
  type BrowserChromeInsets,
  type BrowserExecuteCommand,
  type BrowserExecuteResult,
  type BrowserPageSnapshot,
  type BrowserTabDescriptor,
  type BrowserTabId,
  type BrowserTabSummary,
  type BrowserTabsState,
  parseBrowserTabId,
  parseBrowserUrl,
} from "@answra/shared";
import type { BrowserWindow } from "electron";
import { READ_PAGE_PROBE_SCRIPT } from "../cdp/readPageProbeScript";
import { BROWSER_NEW_TAB_URL, displayBrowserUrl } from "./newTabPage";
import { createSessionState } from "./sessionState";
import {
  createTabEntry,
  goBackTab,
  goForwardTab,
  navigateTab,
  reloadTab as reloadTabEntry,
  type TabEntry,
  type TabEntryHost,
  waitForTabLoad,
} from "./tabEntry";
import { type BrowserToolPort, executeBrowserCommand } from "./toolCommands";
import { createBrowserViewMount } from "./viewMount";

/** 当前活动标签的页面事实；由 controller 与全屏合并成 `BrowserWindowState`。 */
export interface BrowserActiveTabFacts {
  url: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  error?: "navigation-failed";
}

export interface BrowserSessionHost {
  /** 标签或页面事实变化；controller 按 renderer 就绪状态决定是否推送。 */
  onChanged: () => void;
  /** 最后一个标签关闭；controller 隐藏窗口，重新打开时补空白标签。 */
  onEmpty: () => void;
}

export interface BrowserSession {
  /** 没有任何标签时补一个空白标签；已有标签时不动。 */
  ensureTab(): void;
  /** 新建标签；达到上限返回 false。 */
  newTab(url?: string): boolean;
  closeTab(tabId: BrowserTabId): boolean;
  selectTab(tabId: BrowserTabId): boolean;
  /** 标签拖拽排序；顺序规则来自 agent，这里只应用结果。 */
  moveTab(tabId: BrowserTabId, toIndex: number): boolean;
  /** 重新加载指定标签，供右键菜单使用；不是活动标签也能刷新。 */
  reloadTab(tabId: BrowserTabId): boolean;
  /** 指定标签当前可展示的地址；不存在或已销毁时返回 undefined。 */
  getTabUrl(tabId: BrowserTabId): string | undefined;
  /** 只接受已校验的 http/https 地址。 */
  navigate(url: string): void;
  goBack(): void;
  goForward(): void;
  reload(): void;
  getActiveFacts(): BrowserActiveTabFacts | undefined;
  getTabsState(): BrowserTabsState | undefined;
  /** 只读快照；页面销毁或 CDP 失败时 reject。 */
  snapshotActiveTab(): Promise<BrowserPageSnapshot>;
  /** 浏览器工具命令的唯一执行口；命令入口按 schema 校验。 */
  execute(command: BrowserExecuteCommand): Promise<BrowserExecuteResult>;
  setContentBounds(bounds: { width: number; height: number }): void;
  /** chrome 实际占用的边距；由渲染器测量后上报，原生页面按此让位。 */
  setChromeInsets(insets: BrowserChromeInsets): void;
  dispose(): void;
}

export function createBrowserSession(
  window: BrowserWindow,
  host: BrowserSessionHost,
): BrowserSession {
  const state = createSessionState({
    top: BROWSER_CHROME_HEIGHT,
    bottom: 0,
    left: 0,
    right: 0,
  });
  const { entries } = state;
  const mount = createBrowserViewMount(window, state);

  const entryHost: TabEntryHost = {
    isDisposed: () => state.disposed,
    onChange: notify,
    onWindowOpen: (url) => {
      const opened = parseBrowserUrl(url);
      if (opened) newTab(opened);
    },
  };

  const toolPort: BrowserToolPort = {
    listTabs: listTabDescriptors,
    newTab: (url) => (newTab(url) ? activeTabId(state.layout) : undefined),
    closeTab,
    selectTab,
    hasTab: (tabId) => entries.has(tabId),
    snapshot: (tabId) => captureSnapshot(requireEntry(tabId)),
    navigateAndSnapshot: async (tabId, url) => {
      const entry = requireEntry(tabId);
      navigateTab(entry, entryHost, url);
      if (!(await waitForTabLoad(entry))) return undefined;
      return captureSnapshot(entry);
    },
    evaluate: (tabId, expression) => requireEntry(tabId).cdp.evaluate(expression),
    evaluateAsync: (tabId, expression) => requireEntry(tabId).cdp.evaluateAsync(expression),
    screenshot: (tabId, fullPage) =>
      requireEntry(tabId).cdp.captureScreenshot({ ...(fullPage ? { fullPage: true } : {}) }),
  };

  function notify(): void {
    if (state.disposed) return;
    host.onChanged();
  }

  function entryOf(tabId: BrowserTabId | undefined): TabEntry | undefined {
    return tabId === undefined ? undefined : entries.get(tabId);
  }

  function requireEntry(tabId: BrowserTabId): TabEntry {
    const entry = entries.get(tabId);
    if (!entry) throw new Error("browser-tab-missing");
    return entry;
  }

  function activeEntry(): TabEntry | undefined {
    return entryOf(activeTabId(state.layout));
  }

  function ensureTab(): void {
    if (state.disposed || state.layout.length > 0) return;
    newTab();
  }

  function newTab(url?: string): boolean {
    if (state.disposed) return false;
    const tabId = parseBrowserTabId(`tab_${state.ordinal + 1}`);
    const result = addBrowserTab(state.layout, tabId);
    if (!result.ok) return false;
    state.ordinal += 1;
    const entry = createTabEntry(tabId, entryHost);
    entries.set(tabId, entry);
    state.layout = result.tabs;
    mount.mountActive();
    // navigateTab 会通知一次；这里不重复推送。
    navigateTab(entry, entryHost, url ?? BROWSER_NEW_TAB_URL);
    return true;
  }

  function closeTab(tabId: BrowserTabId): boolean {
    if (state.disposed) return false;
    const result = closeBrowserTab(state.layout, tabId);
    if (!result.ok) return false;
    state.layout = result.tabs;
    const entry = entries.get(tabId);
    if (entry) {
      mount.unmount(entry);
      entries.delete(tabId);
      entry.cdp.dispose();
      mount.closeContents(entry);
    }
    mount.mountActive();
    notify();
    if (state.layout.length === 0) host.onEmpty();
    return true;
  }

  function selectTab(tabId: BrowserTabId): boolean {
    if (state.disposed) return false;
    const result = activateBrowserTab(state.layout, tabId);
    if (!result.ok) return false;
    state.layout = result.tabs;
    mount.mountActive();
    notify();
    return true;
  }

  function moveTab(tabId: BrowserTabId, toIndex: number): boolean {
    if (state.disposed) return false;
    const result = moveBrowserTab(state.layout, tabId, toIndex);
    if (!result.ok) return false;
    // 顺序只影响标签条；活动标签随槽位移动，不需要重新挂载原生视图。
    state.layout = result.tabs;
    notify();
    return true;
  }

  function getTabUrl(tabId: BrowserTabId): string | undefined {
    const contents = entries.get(tabId)?.view.webContents;
    if (!contents || contents.isDestroyed()) return undefined;
    return displayBrowserUrl(contents.getURL());
  }

  function navigate(url: string): void {
    const entry = activeEntry();
    if (entry) navigateTab(entry, entryHost, url);
  }

  function goBack(): void {
    const entry = activeEntry();
    if (entry) goBackTab(entry, entryHost);
  }

  function goForward(): void {
    const entry = activeEntry();
    if (entry) goForwardTab(entry, entryHost);
  }

  function reload(): void {
    const entry = activeEntry();
    if (entry) reloadTabEntry(entry, entryHost);
  }

  function reloadTab(tabId: BrowserTabId): boolean {
    const entry = entries.get(tabId);
    if (!entry) return false;
    reloadTabEntry(entry, entryHost);
    return true;
  }

  function getActiveFacts(): BrowserActiveTabFacts | undefined {
    const entry = activeEntry();
    if (!entry) return undefined;
    const contents = entry.view.webContents;
    if (contents.isDestroyed()) {
      return {
        url: "",
        canGoBack: false,
        canGoForward: false,
        loading: false,
        ...(entry.error === undefined ? {} : { error: entry.error }),
      };
    }
    return {
      url: displayBrowserUrl(contents.getURL()),
      canGoBack: contents.canGoBack(),
      canGoForward: contents.canGoForward(),
      loading: entry.loading,
      ...(entry.error === undefined ? {} : { error: entry.error }),
    };
  }

  function getTabsState(): BrowserTabsState | undefined {
    const first = state.layout[0];
    if (!first) return undefined;
    // desktop 尚未实现挂起，布局实际上总有 active；若将来全部挂起，这里应改为可选
    // activeTabId，而不是把第一个标签谎报成 active。
    const activeId = activeTabId(state.layout) ?? first.tabId;
    const tabs = state.layout.map((slot): BrowserTabSummary => {
      const entry = entries.get(slot.tabId);
      const contents = entry?.view.webContents;
      return {
        tabId: slot.tabId,
        title: entry?.title ?? "",
        url: contents && !contents.isDestroyed() ? displayBrowserUrl(contents.getURL()) : "",
        loading: entry?.loading ?? false,
        active: slot.tabId === activeId,
        ...(entry?.favicon === undefined ? {} : { favicon: entry.favicon }),
      };
    });
    return { tabs, activeTabId: activeId };
  }

  async function captureSnapshot(entry: TabEntry): Promise<BrowserPageSnapshot> {
    const contents = entry.view.webContents;
    if (contents.isDestroyed()) throw new Error("browser-tab-destroyed");
    const generation = entry.generation + 1;
    entry.generation = generation;
    const probe = await entry.cdp.evaluate(READ_PAGE_PROBE_SCRIPT);
    const built = buildBrowserPageSnapshot({
      tabId: entry.tabId,
      generation,
      url: displayBrowserUrl(contents.getURL()),
      probe,
    });
    if (!built.ok) throw new Error(`browser-snapshot-invalid: ${built.reason}`);
    return built.snapshot;
  }

  async function snapshotActiveTab(): Promise<BrowserPageSnapshot> {
    const entry = activeEntry();
    if (!entry) throw new Error("browser-tab-missing");
    return captureSnapshot(entry);
  }

  function listTabDescriptors(): readonly BrowserTabDescriptor[] {
    return state.layout.map((slot) => {
      const entry = entries.get(slot.tabId);
      const contents = entry?.view.webContents;
      return {
        tabId: slot.tabId,
        title: entry?.title ?? "",
        url: contents && !contents.isDestroyed() ? displayBrowserUrl(contents.getURL()) : "",
        residency: slot.residency,
      };
    });
  }

  async function execute(command: BrowserExecuteCommand): Promise<BrowserExecuteResult> {
    if (state.disposed) return { ok: false, code: "browser-closed", message: "浏览器已关闭" };
    return executeBrowserCommand(command, toolPort);
  }

  function dispose(): void {
    if (state.disposed) return;
    state.disposed = true;
    for (const entry of entries.values()) {
      mount.unmount(entry);
      entry.cdp.dispose();
      mount.closeContents(entry);
    }
    entries.clear();
    state.layout = [];
    state.mountedTabId = undefined;
  }

  return {
    ensureTab,
    newTab,
    closeTab,
    selectTab,
    moveTab,
    reloadTab,
    getTabUrl,
    navigate,
    goBack,
    goForward,
    reload,
    getActiveFacts,
    getTabsState,
    snapshotActiveTab,
    execute,
    setContentBounds: mount.setContentBounds,
    setChromeInsets: mount.setChromeInsets,
    dispose,
  };
}
