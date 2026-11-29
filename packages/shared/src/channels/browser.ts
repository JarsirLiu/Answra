/** 浏览器浮窗的 IPC 频道与载荷契约；不含 Electron 类型与执行逻辑。 */

/** Toolbar height in CSS pixels; the native WebContentsView bounds use the same value. */
export const BROWSER_TOOLBAR_HEIGHT = 48;
/** Maximum accepted address-bar input length in characters. */
export const BROWSER_URL_MAX_LENGTH = 2_048;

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
  /** 主进程把当前页面事实推给浏览器浮窗渲染器。 */
  State: "answra:browser:state",
} as const;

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

export function parseBrowserUrl(raw: string): string | undefined {
  if (raw.length === 0 || raw.length > BROWSER_URL_MAX_LENGTH) return undefined;
  return BROWSER_URL_PATTERN.test(raw) ? raw : undefined;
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
    response: { fullscreen: boolean; blocked: boolean };
  };
  [BrowserChannels.State]: { request: BrowserWindowState; response: undefined };
}
