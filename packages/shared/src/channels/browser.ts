/** 浏览器浮窗的 IPC 频道与载荷契约；不含 Electron 类型与执行逻辑。 */
import type { BrowserTabId } from "../schema/browser";

/** Toolbar height in CSS pixels; the native WebContentsView bounds use the same value. */
export const BROWSER_TOOLBAR_HEIGHT = 40;
/** Tab strip height in CSS pixels; the strip sits above the toolbar in the same DOM chrome. */
export const BROWSER_TABSTRIP_HEIGHT = 40;
/** Total DOM chrome height: the native WebContentsView starts below tab strip plus toolbar. */
export const BROWSER_CHROME_HEIGHT = BROWSER_TABSTRIP_HEIGHT + BROWSER_TOOLBAR_HEIGHT;
/** Maximum accepted address-bar input length in characters. */
export const BROWSER_URL_MAX_LENGTH = 2_048;
/** 地址栏与新标签页共用的搜索端点；搜索词只发往这里，不扩散到其他第三方。 */
export const BROWSER_SEARCH_BASE_URL = "https://www.bing.com/search?q=";

export const BrowserChannels = {
  /** 主窗口渲染器请求打开或聚焦浏览器浮窗。 */
  Open: "answra:browser:open",
  /** 浏览器浮窗渲染器就绪后请求当前页面状态。 */
  Ready: "answra:browser:ready",
  /** 浏览器浮窗渲染器请求关闭（隐藏）窗口。 */
  Close: "answra:browser:close",
  /** 浏览器浮窗渲染器请求导航到地址。 */
  Navigate: "answra:browser:navigate",
  /** 浏览器浮窗渲染器请求后退。 */
  Back: "answra:browser:back",
  /** 浏览器浮窗渲染器请求前进。 */
  Forward: "answra:browser:forward",
  /** 浏览器浮窗渲染器请求刷新。 */
  Reload: "answra:browser:reload",
  /** 浏览器浮窗渲染器请求切换遮蔽式全屏；隐身模式下主进程拒绝。 */
  Fullscreen: "answra:browser:fullscreen",
  /** 浏览器浮窗渲染器请求新建标签页；未给地址时打开空白页。 */
  NewTab: "answra:browser:new-tab",
  /** 浏览器浮窗渲染器请求关闭指定标签页。 */
  CloseTab: "answra:browser:close-tab",
  /** 浏览器浮窗渲染器请求切换到指定标签页。 */
  SelectTab: "answra:browser:select-tab",
  /** 浏览器浮窗渲染器请求把标签移动到目标下标（标签拖拽排序）。 */
  MoveTab: "answra:browser:move-tab",
  /** 浏览器浮窗渲染器请求为指定标签打开原生右键菜单。 */
  ContextMenu: "answra:browser:context-menu",
  /** 渲染器上报 chrome 实际占用的边距，主进程据此给原生页面让位。 */
  Layout: "answra:browser:layout",
  /** 渲染器上报标题栏叠层颜色，主进程同步原生窗口控件。 */
  TitleBarTheme: "answra:browser:title-bar-theme",
  /** 主进程把标签页事实推给浏览器浮窗渲染器。 */
  Tabs: "answra:browser:tabs",
  /** 主进程把当前页面事实推给浏览器浮窗渲染器。 */
  State: "answra:browser:state",
} as const;

/** chrome（页签条、工具栏、查找条、下载栏等）实际占用的边距；原生页面按此让位。 */
export interface BrowserChromeInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** 标题栏叠层主题；颜色来自渲染器解析后的 `--panel` / `--ink`。 */
export interface BrowserTitleBarTheme {
  color: string;
  symbolColor: string;
}

/** 标签条展示所需的单个标签事实；不含页面正文。 */
export interface BrowserTabSummary {
  tabId: BrowserTabId;
  title: string;
  url: string;
  loading: boolean;
  /** 是否当前挂载并接收导航的标签页；同一时刻只有一个。 */
  active: boolean;
  /** 站点真实 favicon 的 URL（http(s) 或 data:image）；无则渲染地球占位。 */
  favicon?: string;
}

/** 标签条完整事实；`activeTabId` 必然存在于 `tabs` 中。 */
export interface BrowserTabsState {
  tabs: readonly BrowserTabSummary[];
  activeTabId: BrowserTabId;
}

/** 浏览器浮窗展示所需的页面事实；不含页面正文，正文只经 agent 的有界快照进入模型。 */
export interface BrowserWindowState {
  /** 当前已提交的地址，未导航时为空。 */
  url: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  /** 当前窗口是否处于遮蔽式全屏；由主进程窗口事件同步。 */
  fullscreen: boolean;
  /** 稳定错误码；导航失败时由主进程写入。 */
  error?: "navigation-failed";
}

/**
 * 只接受 http/https 地址；拒绝凭据、非网络协议、空白与超长输入。
 * shared 的编译目标没有 DOM/Node 类型，不能在这里用全局 URL 做归一化。
 */
const BROWSER_URL_PATTERN = /^https?:\/\/[^\s/?#:@\\]+(?::\d{1,5})?(?:[/?#][^\s\\]*)?$/i;
/** 无协议输入只接受 host（含可选端口）与路径，不能带 scheme 或凭据。 */
const BARE_HOST_PATTERN = /^[^\s/?#:@\\]+(?::\d{1,5})?(?:[/?#][^\s\\]*)?$/;
const EXPLICIT_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;
const LOCAL_HOST_PATTERN = /^(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?)(?::\d{1,5})?$/i;
const CUSTOM_PORT_PATTERN = /:\d{1,5}(?:[/?#]|$)/;
const DEFAULT_PORT_PATTERN = /:(?:80|443)(?:[/?#]|$)/;

/**
 * 按浏览器地址栏习惯补全协议：公网域名走 https，本机与显式非默认端口走 http。
 * 拒绝非 http(s) 协议、凭据和搜索词，避免把普通输入变成任意协议导航。
 */
export function normalizeBrowserUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > BROWSER_URL_MAX_LENGTH) return undefined;
  if (EXPLICIT_SCHEME_PATTERN.test(trimmed)) {
    if (!/^https?:\/\//i.test(trimmed)) return undefined;
    return BROWSER_URL_PATTERN.test(trimmed) ? trimmed : undefined;
  }
  // javascript:/data:/file: 等没有 `//` 的协议也不能漏过去。
  if (!BARE_HOST_PATTERN.test(trimmed)) return undefined;
  const host = trimmed.split(/[/?#]/)[0] ?? "";
  if (!host.includes(".") && !LOCAL_HOST_PATTERN.test(host)) return undefined;
  const preferHttp =
    LOCAL_HOST_PATTERN.test(host) ||
    (CUSTOM_PORT_PATTERN.test(host) && !DEFAULT_PORT_PATTERN.test(host));
  const normalized = `${preferHttp ? "http" : "https"}://${trimmed}`;
  return BROWSER_URL_PATTERN.test(normalized) ? normalized : undefined;
}

/** IPC 与导航的统一校验入口；返回的总是可直接 loadURL 的完整地址。 */
export function parseBrowserUrl(raw: string): string | undefined {
  return normalizeBrowserUrl(raw);
}

/**
 * 地址栏输入解析：能识别为网址时补全协议并校验，否则当作搜索词走固定引擎。
 * 仍拒绝任何非 http(s) 协议与凭据，避免把地址栏变成任意协议入口。
 */
export function resolveBrowserAddress(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > BROWSER_URL_MAX_LENGTH) return undefined;
  const url = normalizeBrowserUrl(trimmed);
  if (url !== undefined) return url;
  if (EXPLICIT_SCHEME_PATTERN.test(trimmed) || /^[a-z][a-z0-9+.-]*:/i.test(trimmed))
    return undefined;
  if (/[\\@]/.test(trimmed)) return undefined;
  return `${BROWSER_SEARCH_BASE_URL}${encodeURIComponent(trimmed)}`;
}

/** 区分「搜索词解析结果」与「直接网址」：搜索走新标签页，网址在当前标签导航。 */
export function isBrowserSearchUrl(url: string): boolean {
  return url.startsWith(BROWSER_SEARCH_BASE_URL);
}

export interface BrowserChannelMap {
  [BrowserChannels.Open]: { request: undefined; response: { opened: boolean } };
  [BrowserChannels.Ready]: { request: undefined; response: undefined };
  [BrowserChannels.Close]: { request: undefined; response: undefined };
  [BrowserChannels.Navigate]: { request: { url: string }; response: undefined };
  [BrowserChannels.Back]: { request: undefined; response: undefined };
  [BrowserChannels.Forward]: { request: undefined; response: undefined };
  [BrowserChannels.Reload]: { request: undefined; response: undefined };
  [BrowserChannels.Fullscreen]: {
    request: undefined;
    /** 只回报是否被隐身模式拒绝；当前全屏事实由 `State` 推送，不在同步返回值里猜。 */
    response: { blocked: boolean };
  };
  [BrowserChannels.NewTab]: { request: { url?: string }; response: undefined };
  [BrowserChannels.CloseTab]: { request: { tabId: BrowserTabId }; response: undefined };
  [BrowserChannels.SelectTab]: { request: { tabId: BrowserTabId }; response: undefined };
  [BrowserChannels.MoveTab]: {
    request: { tabId: BrowserTabId; toIndex: number };
    response: undefined;
  };
  [BrowserChannels.ContextMenu]: { request: { tabId: BrowserTabId }; response: undefined };
  [BrowserChannels.Layout]: { request: BrowserChromeInsets; response: undefined };
  [BrowserChannels.TitleBarTheme]: { request: BrowserTitleBarTheme; response: undefined };
  [BrowserChannels.Tabs]: { request: BrowserTabsState; response: undefined };
  [BrowserChannels.State]: { request: BrowserWindowState; response: undefined };
}
