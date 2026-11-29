import {
  BROWSER_CHROME_HEIGHT,
  BROWSER_TAB_MAX_COUNT,
  BROWSER_TABSTRIP_HEIGHT,
  type BrowserTabSummary,
  type BrowserTabsState,
  type BrowserWindowState,
  type DesktopBridge,
  isBrowserSearchUrl,
  resolveBrowserAddress,
} from "@answra/shared";
import {
  ArrowLeft,
  ArrowRight,
  Globe,
  Lock,
  Maximize2,
  Minimize2,
  Plus,
  RotateCw,
  Search,
  Star,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { IconButton } from "../components/controls/IconButton";
import { SurfaceButton } from "../components/controls/SurfaceButton";
import { loadColorGroups, useAppTheme } from "../theme";
import "./BrowserWindow.css";

interface BrowserWindowAppProps {
  /** 桌面平台桥；默认使用 preload 注入的 window.answra，测试可注入 mock。 */
  bridge?: DesktopBridge;
}

/** 标签条文案：优先页面标题，其次地址，空白标签给固定占位。 */
function tabLabel(tab: BrowserTabSummary): string {
  return tab.title.trim() || tab.url || "新标签页";
}

/**
 * 站点 favicon：优先展示页面真实图标；缺失或加载失败时回退到稳定的地球占位。
 * `key` 绑定 URL，换站点后重置失败状态，新图标仍可正常尝试。
 */
function BrowserTabFavicon({ favicon }: { favicon?: string }) {
  const [failed, setFailed] = useState(false);
  if (!favicon || failed) {
    return <Globe className="browser-tab-favicon" size={16} strokeWidth={1.8} />;
  }
  return (
    <img
      alt=""
      className="browser-tab-favicon"
      draggable={false}
      key={favicon}
      onError={() => setFailed(true)}
      referrerPolicy="no-referrer"
      src={favicon}
    />
  );
}

/**
 * 浏览器外壳渲染器：原生 WebContentsView 占据下方区域，这里只画页签条与工具栏。
 * 布局参考普通浏览器：页签条 → 导航键 + 地址栏 → 页面区域。
 */
export function BrowserWindowApp({ bridge }: BrowserWindowAppProps) {
  const platform = bridge ?? (globalThis as { answra?: DesktopBridge }).answra;
  const [state, setState] = useState<BrowserWindowState | null>(null);
  const [tabs, setTabs] = useState<BrowserTabsState | null>(null);
  const [address, setAddress] = useState("");
  const [fullscreenBlocked, setFullscreenBlocked] = useState(false);
  useAppTheme(undefined, { ambientFollow: false, colorGroups: loadColorGroups() });

  useEffect(() => {
    const stopState = platform?.onBrowserState?.((next) => setState(next));
    const stopTabs = platform?.onBrowserTabs?.((next) => setTabs(next));
    platform?.requestBrowserState?.();
    return () => {
      stopState?.();
      stopTabs?.();
    };
  }, [platform]);

  useEffect(() => {
    setAddress(state?.url ?? "");
  }, [state?.url]);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmed = address.trim();
    if (!trimmed) return;
    const resolved = resolveBrowserAddress(trimmed);
    if (!resolved) return;
    // 搜索词开新标签页，保留当前页面；直接输入的网址仍在当前标签导航。
    if (isBrowserSearchUrl(resolved)) platform?.newBrowserTab?.(resolved);
    else platform?.navigateBrowser?.(resolved);
  }

  async function toggleFullscreen(): Promise<void> {
    const result = await platform?.toggleBrowserFullscreen?.();
    setFullscreenBlocked(result?.blocked ?? false);
  }

  const tabCount = tabs?.tabs.length ?? 0;
  const secure = address.toLowerCase().startsWith("https://");

  return (
    <main className="browser-window-root" style={{ height: BROWSER_CHROME_HEIGHT }}>
      <nav
        aria-label="标签页"
        className="browser-tabstrip"
        style={{ height: BROWSER_TABSTRIP_HEIGHT }}
      >
        <div className="browser-tabs">
          {tabs?.tabs.map((tab) => {
            const label = tabLabel(tab);
            const active = tab.tabId === tabs.activeTabId;
            return (
              <div className="browser-tab" data-active={active} key={tab.tabId}>
                <SurfaceButton
                  aria-current={active ? "page" : undefined}
                  className="browser-tab-select"
                  onClick={() => platform?.selectBrowserTab?.(tab.tabId)}
                  size="sm"
                  title={tab.url || label}
                  variant="quiet"
                >
                  <BrowserTabFavicon favicon={tab.favicon} />
                  <span className="browser-tab-label">{label}</span>
                </SurfaceButton>
                <IconButton
                  className="browser-tab-close"
                  icon={X}
                  label={`关闭标签页：${label}`}
                  onClick={() => platform?.closeBrowserTab?.(tab.tabId)}
                  size="sm"
                  variant="quiet"
                />
              </div>
            );
          })}
        </div>
        <IconButton
          className="browser-new-tab"
          disabled={tabCount >= BROWSER_TAB_MAX_COUNT}
          icon={Plus}
          label="新建标签页"
          onClick={() => platform?.newBrowserTab?.()}
          size="sm"
          variant="quiet"
        />
      </nav>
      <form className="browser-toolbar" onSubmit={submit}>
        <div className="browser-nav-buttons">
          <IconButton
            icon={ArrowLeft}
            label="后退"
            onClick={() => platform?.browserBack?.()}
            size="sm"
            variant="quiet"
          />
          <IconButton
            icon={ArrowRight}
            label="前进"
            onClick={() => platform?.browserForward?.()}
            size="sm"
            variant="quiet"
          />
          <IconButton
            icon={RotateCw}
            label="刷新"
            onClick={() => platform?.browserReload?.()}
            size="sm"
            variant="quiet"
          />
        </div>
        <div className="browser-omnibox">
          <span aria-hidden="true" className="browser-omnibox-icon">
            {secure ? <Lock size={13} strokeWidth={2} /> : <Globe size={13} strokeWidth={2} />}
          </span>
          <input
            aria-label="地址栏"
            className="browser-address"
            onChange={(event) => setAddress(event.target.value)}
            placeholder="搜索或输入 Web 地址"
            spellCheck={false}
            value={address}
          />
          <span aria-hidden="true" className="browser-omnibox-trailing">
            <Star size={13} strokeWidth={1.8} />
            <Search size={13} strokeWidth={1.8} />
          </span>
        </div>
        {fullscreenBlocked ? (
          <span className="browser-error" role="status">
            隐身模式不支持全屏
          </span>
        ) : state?.error === "navigation-failed" ? (
          <span className="browser-error" role="status">
            加载失败
          </span>
        ) : null}
        <IconButton
          icon={state?.fullscreen ? Minimize2 : Maximize2}
          label={state?.fullscreen ? "退出全屏" : "进入全屏"}
          onClick={() => void toggleFullscreen()}
          size="sm"
          variant="quiet"
        />
        <IconButton
          icon={X}
          label="关闭浏览器面板"
          onClick={() => platform?.closeBrowserWindow?.()}
          size="sm"
          variant="quiet"
        />
      </form>
    </main>
  );
}
