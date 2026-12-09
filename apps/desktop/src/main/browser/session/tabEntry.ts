/**
 * 单个标签页的 webContents 事件接线与导航状态机。
 *
 * 只把 Chromium 事件翻译成 entry 事实（加载/错误/图标/证书重试），并通过 host 通知宿主；
 * 不持有标签顺序、不创建窗口、不决定工具语义。
 */
import type { BrowserTabId } from "@answra/shared";
import { WebContentsView } from "electron";
import { type BrowserCdpBinding, createBrowserCdpBinding } from "../cdp/browserCdpBinding";

/** Chromium 的 `did-fail-load` 用 -3 表示主动取消，不算导航失败。 */
const ERR_ABORTED = -3;
/** 证书未覆盖请求主机名；Chrome/Edge 的浏览器层会在 www 与裸域之间静默重试。 */
const ERR_CERT_COMMON_NAME_INVALID = -200;
/** 工具导航后等待页面落定的上限；超时按失败返回，让模型重新观察，不重试同一动作。 */
const BROWSER_LOAD_TIMEOUT_MS = 10_000;

const FAVICON_URL_MAX_LENGTH = 2_048;
/** 浏览器标签共用的持久化分区；只在这里定义，避免多份字符串漂移。 */
const BROWSER_PARTITION = "persist:answra-browser";

export interface TabEntry {
  tabId: BrowserTabId;
  view: WebContentsView;
  cdp: BrowserCdpBinding;
  title: string;
  /** 页面声明的站点图标；导航到新地址时清空，等新页面的 favicon 事件回填。 */
  favicon?: string;
  loading: boolean;
  error?: "navigation-failed";
  /** 本次导航是否已尝试过 www/裸域互换，避免两个主机都证书无效时来回重试。 */
  hostFallbackTried?: boolean;
  /** 当前导航正由 www/裸域互换触发；工具等待加载时据此跳过原始失败。 */
  hostFallbackRetrying?: boolean;
  /** 每次导航递增；迟到的旧 loadURL 失败不得覆盖新导航。 */
  navigationToken: number;
  /** 按标签单调递增；在抓取开始时分配，迟到的旧结果 generation 更小。 */
  generation: number;
}

/** 标签事件需要的宿主能力；由 `browserSession` 提供，避免这里反向依赖标签布局。 */
export interface TabEntryHost {
  isDisposed(): boolean;
  /** 标签或页面事实变化。 */
  onChange(): void;
  /** 页面请求 `window.open`；由宿主决定是否开新标签。 */
  onWindowOpen(url: string): void;
}

/**
 * 证书只签给 www 或只签给裸域时，返回另一个主机名的地址。
 *
 * 这是 Chrome/Edge 的 `SSLCommonNameMismatchHandling` 行为：它位于浏览器的
 * browser layer，Electron 只带 content layer，所以内置浏览器不会自动命中。
 * 只互换 `www.` 前缀，不猜测其他子域，也不处理 IP 与单标签主机。
 */
export function alternateWwwUrl(rawUrl: string): string | undefined {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  const host = url.hostname;
  if (host.endsWith(".") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return undefined;
  if (host.startsWith("www.")) {
    const bare = host.slice(4);
    if (!bare.includes(".")) return undefined;
    url.hostname = bare;
    return url.href;
  }
  if (host.split(".").filter(Boolean).length < 2) return undefined;
  url.hostname = `www.${host}`;
  return url.href;
}

export function createTabEntry(tabId: BrowserTabId, host: TabEntryHost): TabEntry {
  const view = new WebContentsView({
    webPreferences: {
      partition: BROWSER_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Agent 静默创建的窗口保持隐藏；不关节流会让隐藏页面的定时器/异步任务被降速，
      // 截图与等待条件都可能停在旧帧。
      backgroundThrottling: false,
    },
  });
  const entry: TabEntry = {
    tabId,
    view,
    cdp: createBrowserCdpBinding(view.webContents),
    title: "",
    loading: false,
    navigationToken: 0,
    generation: 0,
  };

  const contents = view.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    host.onWindowOpen(url);
    return { action: "deny" };
  });
  // 只认主框架导航：子框架/子资源也会触发 did-start-loading，用它开 spinner 会让
  // 主文档加载完后的子框架再次点亮标签，并顺手清掉上一次失败的错误提示。
  contents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
    if (!isMainFrame || isInPlace) return;
    markLoading(entry, host);
  });
  // 用 did-stop-loading 而不是只依赖 did-finish-load：主文档加载完再启动的子框架/子资源
  // 会再次触发 did-start-loading，但不会再有 did-finish-load，只靠后者会让标签一直转圈。
  // 它只负责收掉 spinner；是否成功由 did-finish-load / did-fail-load 决定。
  contents.on("did-stop-loading", () => markStopped(entry, host));
  contents.on("did-finish-load", () => markLoaded(entry, host));
  contents.on("did-fail-load", (_event, errorCode, _description, validatedURL, isMainFrame) => {
    if (errorCode === ERR_ABORTED) return;
    if (!isMainFrame) return;
    if (
      errorCode === ERR_CERT_COMMON_NAME_INVALID &&
      tryHostFallback(entry, host, validatedURL || contents.getURL())
    ) {
      return;
    }
    markFailed(entry, host);
  });
  contents.on("did-navigate", () => host.onChange());
  contents.on("did-navigate-in-page", () => host.onChange());
  contents.on("page-title-updated", (_event, title) => {
    entry.title = title;
    host.onChange();
  });
  contents.on("page-favicon-updated", (_event, favicons: string[]) => {
    const favicon = favicons.map(acceptFaviconUrl).find((url) => url !== undefined);
    if (favicon === undefined || favicon === entry.favicon) return;
    entry.favicon = favicon;
    host.onChange();
  });
  contents.on("destroyed", () => entry.cdp.dispose());

  return entry;
}

/** 导航到显式地址；工具与地址栏共用，证书互换通过 `keepHostFallback` 保留防循环凭据。 */
export function navigateTab(
  entry: TabEntry,
  host: TabEntryHost,
  url: string,
  options?: { keepHostFallback?: boolean },
): void {
  if (host.isDisposed() || entry.view.webContents.isDestroyed()) return;
  // 导航会重建 CDP 会话，先断开；下一次快照按需重新 attach。
  entry.cdp.detach();
  entry.error = undefined;
  entry.favicon = undefined;
  entry.loading = true;
  if (options?.keepHostFallback !== true) entry.hostFallbackTried = undefined;
  entry.navigationToken += 1;
  const token = entry.navigationToken;
  void entry.view.webContents.loadURL(url).catch(() => {
    if (host.isDisposed()) return;
    // 旧导航的迟到失败不覆盖已开始的新导航；证书互换是主动接管，也不按失败处理。
    if (entry.navigationToken !== token || entry.hostFallbackRetrying === true) return;
    markFailed(entry, host);
  });
  host.onChange();
}

export function goBackTab(entry: TabEntry, host: TabEntryHost): void {
  const contents = entry.view.webContents;
  if (contents.isDestroyed() || !contents.canGoBack()) return;
  entry.cdp.detach();
  entry.error = undefined;
  entry.hostFallbackTried = undefined;
  entry.loading = true;
  contents.goBack();
  host.onChange();
}

export function goForwardTab(entry: TabEntry, host: TabEntryHost): void {
  const contents = entry.view.webContents;
  if (contents.isDestroyed() || !contents.canGoForward()) return;
  entry.cdp.detach();
  entry.error = undefined;
  entry.hostFallbackTried = undefined;
  entry.loading = true;
  contents.goForward();
  host.onChange();
}

export function reloadTab(entry: TabEntry, host: TabEntryHost): void {
  const contents = entry.view.webContents;
  if (contents.isDestroyed()) return;
  entry.cdp.detach();
  entry.error = undefined;
  entry.hostFallbackTried = undefined;
  entry.loading = true;
  contents.reload();
  host.onChange();
}

/**
 * 等待主文档落定。工具用在 `navigate` 之后；超时按失败返回。
 * 证书互换期间的原始失败不上报，继续等重试结果。
 */
export function waitForTabLoad(entry: TabEntry): Promise<boolean> {
  const contents = entry.view.webContents;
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
    const fail = (
      _event: unknown,
      _errorCode: number,
      _description: string,
      _url: string,
      isMainFrame: boolean,
    ): void => {
      if (isMainFrame && entry.hostFallbackRetrying === true) return;
      settle(false);
    };
    const timer = setTimeout(() => settle(false), BROWSER_LOAD_TIMEOUT_MS);
    contents.on("did-finish-load", finish);
    contents.on("did-fail-load", fail);
  });
}

function markLoading(entry: TabEntry, host: TabEntryHost): void {
  entry.loading = true;
  entry.hostFallbackRetrying = undefined;
  delete entry.error;
  host.onChange();
}

function markLoaded(entry: TabEntry, host: TabEntryHost): void {
  entry.loading = false;
  entry.hostFallbackRetrying = undefined;
  delete entry.error;
  host.onChange();
}

/**
 * 加载停止只收 spinner，不能删除错误：主文档失败后 Chromium 仍会触发
 * `did-stop-loading`，若在这里清空 `error`，「加载失败」会被瞬间抹掉。
 */
function markStopped(entry: TabEntry, host: TabEntryHost): void {
  if (!entry.loading) return;
  entry.loading = false;
  host.onChange();
}

function markFailed(entry: TabEntry, host: TabEntryHost): void {
  entry.loading = false;
  entry.hostFallbackRetrying = undefined;
  entry.error = "navigation-failed";
  host.onChange();
}

/**
 * 证书主机名不匹配时，按 Chrome/Edge 的方式改用另一个 www 主机名重试一次。
 * 重试本身失败（同样 -200）时不再循环，交给调用方标记失败。
 */
function tryHostFallback(entry: TabEntry, host: TabEntryHost, failedUrl: string): boolean {
  if (entry.hostFallbackTried === true) return false;
  const alternate = alternateWwwUrl(failedUrl);
  if (alternate === undefined) return false;
  entry.hostFallbackTried = true;
  entry.hostFallbackRetrying = true;
  navigateTab(entry, host, alternate, { keepHostFallback: true });
  return true;
}

/** 只放行浏览器能安全展示的 favicon URL；超长与非常规协议一律忽略。 */
function acceptFaviconUrl(url: string): string | undefined {
  if (typeof url !== "string" || url.length === 0 || url.length > FAVICON_URL_MAX_LENGTH)
    return undefined;
  return /^(?:https?:\/\/|data:image\/)/i.test(url) ? url : undefined;
}
