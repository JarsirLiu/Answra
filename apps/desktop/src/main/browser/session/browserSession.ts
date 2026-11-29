/**
 * 浏览器标签页会话：标签顺序 / 驻留 / 原生视图 / 页面事实 / 只读快照的唯一 owner。
 *
 * 生命周期迁移调用 `@answra/agent` 的纯规则，不在这里重写；窗口壳（全屏、renderer
 * 就绪、推送）属于 controller。关闭最后一个标签只通知宿主隐藏窗口，不销毁会话。
 */
import {
  activateBrowserTab,
  activeTabId,
  addBrowserTab,
  type BrowserTabLayout,
  buildBrowserPageSnapshot,
  closeBrowserTab,
} from "@answra/agent";
import {
  BROWSER_CHROME_HEIGHT,
  BROWSER_SCREENSHOT_MAX_BYTES,
  type BrowserExecuteCommand,
  type BrowserExecuteResult,
  type BrowserPageSnapshot,
  type BrowserTabDescriptor,
  type BrowserTabId,
  type BrowserTabSummary,
  type BrowserTabsState,
  browserExecuteCommandSchema,
  parseBrowserTabId,
  parseBrowserUrl,
} from "@answra/shared";
import { type BrowserWindow, type WebContents, WebContentsView } from "electron";
import { buildClickScript, buildFillScript, readActionOutcome } from "../cdp/actionScripts";
import { type BrowserCdpBinding, createBrowserCdpBinding } from "../cdp/browserCdpBinding";
import { READ_PAGE_PROBE_SCRIPT } from "../cdp/readPageProbeScript";
import { BROWSER_NEW_TAB_URL, displayBrowserUrl } from "./newTabPage";

const BROWSER_PARTITION = "persist:answra-browser";
/** Chromium 的 `did-fail-load` 用 -3 表示主动取消，不算导航失败。 */
const ERR_ABORTED = -3;
/** 工具导航后等待页面落定的上限；超时按失败返回，让模型重新观察，不重试同一动作。 */
const BROWSER_LOAD_TIMEOUT_MS = 10_000;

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
  /** 只接受已校验的 http/https 地址。 */
  navigate(url: string): void;
  goBack(): void;
  goForward(): void;
  reload(): void;
  getActiveFacts(): BrowserActiveTabFacts | undefined;
  getTabsState(): BrowserTabsState | undefined;
  /** 只读快照；页面销毁或 CDP 失败时 reject。 */
  snapshotActiveTab(): Promise<BrowserPageSnapshot>;
  /** 浏览器工具命令的唯一执行口；命令在入口处按 schema 校验。 */
  execute(command: BrowserExecuteCommand): Promise<BrowserExecuteResult>;
  setContentBounds(bounds: { width: number; height: number }): void;
  dispose(): void;
}

interface TabEntry {
  tabId: BrowserTabId;
  view: WebContentsView;
  cdp: BrowserCdpBinding;
  title: string;
  /** 页面声明的站点图标；导航到新地址时清空，等新页面的 favicon 事件回填。 */
  favicon?: string;
  loading: boolean;
  error?: "navigation-failed";
  /** 按标签单调递增；在抓取开始时分配，迟到的旧结果 generation 更小。 */
  generation: number;
}

const FAVICON_URL_MAX_LENGTH = 2_048;

/** 只放行浏览器能安全展示的 favicon URL；超长与非常规协议一律忽略。 */
function acceptFaviconUrl(url: string): string | undefined {
  if (typeof url !== "string" || url.length === 0 || url.length > FAVICON_URL_MAX_LENGTH)
    return undefined;
  return /^(?:https?:\/\/|data:image\/)/i.test(url) ? url : undefined;
}

export function createBrowserSession(
  window: BrowserWindow,
  host: BrowserSessionHost,
): BrowserSession {
  const entries = new Map<BrowserTabId, TabEntry>();
  let layout: BrowserTabLayout = [];
  let mountedTabId: BrowserTabId | undefined;
  let contentBounds: { width: number; height: number } = { width: 0, height: 0 };
  let ordinal = 0;
  let disposed = false;

  function notify(): void {
    if (disposed) return;
    host.onChanged();
  }

  function entryOf(tabId: BrowserTabId | undefined): TabEntry | undefined {
    return tabId === undefined ? undefined : entries.get(tabId);
  }

  function activeEntry(): TabEntry | undefined {
    return entryOf(activeTabId(layout));
  }

  function createEntry(tabId: BrowserTabId): TabEntry {
    const view = new WebContentsView({
      webPreferences: {
        partition: BROWSER_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    const entry: TabEntry = {
      tabId,
      view,
      cdp: createBrowserCdpBinding(view.webContents),
      title: "",
      loading: false,
      generation: 0,
    };

    const contents = view.webContents;
    contents.setWindowOpenHandler(({ url }) => {
      const opened = parseBrowserUrl(url);
      if (opened) newTab(opened);
      return { action: "deny" };
    });
    contents.on("did-start-loading", () => markLoading(entry));
    contents.on("did-finish-load", () => markLoaded(entry));
    contents.on("did-fail-load", (_event, errorCode) => {
      if (errorCode === ERR_ABORTED) return;
      markFailed(entry);
    });
    contents.on("did-navigate", notify);
    contents.on("did-navigate-in-page", notify);
    contents.on("page-title-updated", (_event, title) => {
      entry.title = title;
      notify();
    });
    contents.on("page-favicon-updated", (_event, favicons: string[]) => {
      const favicon = favicons.map(acceptFaviconUrl).find((url) => url !== undefined);
      if (favicon === undefined || favicon === entry.favicon) return;
      entry.favicon = favicon;
      notify();
    });
    contents.on("destroyed", () => entry.cdp.dispose());

    return entry;
  }

  function markLoading(entry: TabEntry): void {
    entry.loading = true;
    delete entry.error;
    notify();
  }

  function markLoaded(entry: TabEntry): void {
    entry.loading = false;
    delete entry.error;
    notify();
  }

  function markFailed(entry: TabEntry): void {
    entry.loading = false;
    entry.error = "navigation-failed";
    notify();
  }

  function ensureTab(): void {
    if (disposed || layout.length > 0) return;
    newTab();
  }

  function newTab(url?: string): boolean {
    if (disposed) return false;
    const tabId = parseBrowserTabId(`tab_${ordinal + 1}`);
    const result = addBrowserTab(layout, tabId);
    if (!result.ok) return false;
    ordinal += 1;
    const entry = createEntry(tabId);
    entries.set(tabId, entry);
    layout = result.tabs;
    mountActive();
    navigateIn(entry, url ?? BROWSER_NEW_TAB_URL);
    notify();
    return true;
  }

  function closeTab(tabId: BrowserTabId): boolean {
    if (disposed) return false;
    const result = closeBrowserTab(layout, tabId);
    if (!result.ok) return false;
    layout = result.tabs;
    const entry = entries.get(tabId);
    if (entry) {
      unmount(entry);
      entries.delete(tabId);
      entry.cdp.dispose();
      closeContents(entry);
    }
    mountActive();
    notify();
    if (layout.length === 0) host.onEmpty();
    return true;
  }

  function selectTab(tabId: BrowserTabId): boolean {
    if (disposed) return false;
    const result = activateBrowserTab(layout, tabId);
    if (!result.ok) return false;
    layout = result.tabs;
    mountActive();
    notify();
    return true;
  }

  function navigate(url: string): void {
    const entry = activeEntry();
    if (!entry) return;
    navigateIn(entry, url);
  }

  function navigateIn(entry: TabEntry, url: string): void {
    if (disposed || entry.view.webContents.isDestroyed()) return;
    // 导航会重建 CDP 会话，先断开；下一次快照按需重新 attach。
    entry.cdp.detach();
    entry.error = undefined;
    entry.favicon = undefined;
    entry.loading = true;
    void entry.view.webContents.loadURL(url).catch(() => {
      if (disposed) return;
      markFailed(entry);
    });
    notify();
  }

  function goBack(): void {
    const entry = activeEntry();
    const contents = entry?.view.webContents;
    if (!entry || !contents || contents.isDestroyed() || !contents.canGoBack()) return;
    entry.cdp.detach();
    entry.error = undefined;
    entry.loading = true;
    contents.goBack();
    notify();
  }

  function goForward(): void {
    const entry = activeEntry();
    const contents = entry?.view.webContents;
    if (!entry || !contents || contents.isDestroyed() || !contents.canGoForward()) return;
    entry.cdp.detach();
    entry.error = undefined;
    entry.loading = true;
    contents.goForward();
    notify();
  }

  function reload(): void {
    const entry = activeEntry();
    const contents = entry?.view.webContents;
    if (!entry || !contents || contents.isDestroyed()) return;
    entry.cdp.detach();
    entry.error = undefined;
    entry.loading = true;
    contents.reload();
    notify();
  }

  function mountActive(): void {
    if (disposed || window.isDestroyed()) return;
    const nextTabId = activeTabId(layout);
    if (nextTabId === mountedTabId) {
      applyBounds();
      return;
    }
    if (mountedTabId !== undefined) {
      const previous = entries.get(mountedTabId);
      if (previous) unmount(previous);
    }
    const next = entryOf(nextTabId);
    if (!next || next.view.webContents.isDestroyed()) return;
    window.contentView.addChildView(next.view);
    mountedTabId = next.tabId;
    applyBounds();
  }

  function unmount(entry: TabEntry): void {
    if (mountedTabId !== entry.tabId) return;
    mountedTabId = undefined;
    if (window.isDestroyed()) return;
    try {
      window.contentView.removeChildView(entry.view);
    } catch {
      // 窗口或视图已销毁：移除没有补偿动作。
    }
  }

  function applyBounds(): void {
    if (mountedTabId === undefined || window.isDestroyed()) return;
    const entry = entries.get(mountedTabId);
    if (!entry || entry.view.webContents.isDestroyed()) return;
    entry.view.setBounds({
      x: 0,
      y: BROWSER_CHROME_HEIGHT,
      width: contentBounds.width,
      height: Math.max(0, contentBounds.height - BROWSER_CHROME_HEIGHT),
    });
  }

  function closeContents(entry: TabEntry): void {
    if (entry.view.webContents.isDestroyed()) return;
    entry.view.webContents.close();
  }

  function setContentBounds(bounds: { width: number; height: number }): void {
    contentBounds = { width: bounds.width, height: bounds.height };
    applyBounds();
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
    const first = layout[0];
    if (!first) return undefined;
    const activeId = activeTabId(layout) ?? first.tabId;
    const tabs = layout.map((slot): BrowserTabSummary => {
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
    return layout.map((slot) => {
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

  function waitForLoad(contents: WebContents): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false;
      const settle = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        contents.removeListener("did-finish-load", finish);
        contents.removeListener("did-fail-load", fail);
        resolve(ok);
      };
      const finish = (): void => settle(true);
      const fail = (): void => settle(false);
      const timer = setTimeout(() => settle(false), BROWSER_LOAD_TIMEOUT_MS);
      contents.once("did-finish-load", finish);
      contents.once("did-fail-load", fail);
    });
  }

  function toolFailure(
    code: Extract<BrowserExecuteResult, { ok: false }>["code"],
    message: string,
  ): BrowserExecuteResult {
    return { ok: false, code, message };
  }

  async function execute(command: BrowserExecuteCommand): Promise<BrowserExecuteResult> {
    if (disposed) return toolFailure("browser-closed", "浏览器已关闭");
    const parsed = browserExecuteCommandSchema.safeParse(command);
    if (!parsed.success) return toolFailure("invalid-command", "非法浏览器命令");
    const cmd = parsed.data;
    try {
      switch (cmd.method) {
        case "list-tabs":
          return { ok: true, kind: "tabs", tabs: listTabDescriptors() };
        case "new-tab": {
          const url = cmd.url === undefined ? undefined : parseBrowserUrl(cmd.url);
          if (cmd.url !== undefined && url === undefined)
            return toolFailure("navigation-failed", "非法网址");
          if (!newTab(url)) return toolFailure("browser-closed", "标签数已达上限");
          const tabId = activeTabId(layout);
          if (tabId === undefined) return toolFailure("browser-closed", "无法创建标签");
          return { ok: true, kind: "tab", tabId };
        }
        case "close-tab":
          return closeTab(cmd.tabId)
            ? { ok: true, kind: "void" }
            : toolFailure("tab-missing", "标签不存在");
        case "select-tab":
          return selectTab(cmd.tabId)
            ? { ok: true, kind: "void" }
            : toolFailure("tab-missing", "标签不存在");
        case "snapshot": {
          const entry = entries.get(cmd.tabId);
          if (entry === undefined) return toolFailure("tab-missing", "标签不存在");
          return { ok: true, kind: "snapshot", snapshot: await captureSnapshot(entry) };
        }
        case "navigate": {
          const url = parseBrowserUrl(cmd.url);
          if (url === undefined) return toolFailure("navigation-failed", "非法网址");
          const entry = entries.get(cmd.tabId);
          if (entry === undefined) return toolFailure("tab-missing", "标签不存在");
          navigateIn(entry, url);
          if (!(await waitForLoad(entry.view.webContents)))
            return toolFailure("navigation-failed", "页面加载失败或超时");
          return { ok: true, kind: "snapshot", snapshot: await captureSnapshot(entry) };
        }
        case "click":
        case "fill": {
          const entry = entries.get(cmd.tabId);
          if (entry === undefined) return toolFailure("tab-missing", "标签不存在");
          const script =
            cmd.method === "click"
              ? buildClickScript(cmd.ref, cmd.label)
              : buildFillScript(cmd.ref, cmd.value, cmd.label);
          const outcome = readActionOutcome(await entry.cdp.evaluate(script));
          if (!outcome.ok)
            return toolFailure("action-failed", `动作失败：${outcome.error ?? "unknown"}`);
          return { ok: true, kind: "snapshot", snapshot: await captureSnapshot(entry) };
        }
        case "evaluate": {
          const entry = entries.get(cmd.tabId);
          if (entry === undefined) return toolFailure("tab-missing", "标签不存在");
          const value = await entry.cdp.evaluateAsync(cmd.script);
          return { ok: true, kind: "evaluation", value };
        }
        case "screenshot": {
          const entry = entries.get(cmd.tabId);
          if (entry === undefined) return toolFailure("tab-missing", "标签不存在");
          const image = await entry.cdp.captureScreenshot({
            ...(cmd.fullPage ? { fullPage: true } : {}),
          });
          if (image.data.length > Math.ceil((BROWSER_SCREENSHOT_MAX_BYTES * 4) / 3))
            return toolFailure("screenshot-failed", "截图超出传输上限");
          return {
            ok: true,
            kind: "screenshot",
            image: {
              mediaType: "image/jpeg",
              base64: image.data,
              width: image.width,
              height: image.height,
            },
          };
        }
      }
      return toolFailure("invalid-command", "未知浏览器命令");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("destroyed")) return toolFailure("browser-closed", "页面已销毁");
      return toolFailure("snapshot-failed", message);
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const entry of entries.values()) {
      unmount(entry);
      entry.cdp.dispose();
      closeContents(entry);
    }
    entries.clear();
    layout = [];
    mountedTabId = undefined;
  }

  return {
    ensureTab,
    newTab,
    closeTab,
    selectTab,
    navigate,
    goBack,
    goForward,
    reload,
    getActiveFacts,
    getTabsState,
    snapshotActiveTab,
    execute,
    setContentBounds,
    dispose,
  };
}
