import {
  BROWSER_TAB_MAX_COUNT,
  type BrowserTabId,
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
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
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
 * 失败状态按 URL 记录：换站点或换图标后自动重试，不会被上一张坏图永久锁死。
 */
function BrowserTabFavicon({ favicon, loading }: { favicon?: string; loading: boolean }) {
  const [failedFavicon, setFailedFavicon] = useState<string | null>(null);
  if (loading) return <span aria-hidden="true" className="browser-tab-spinner" />;
  if (!favicon || failedFavicon === favicon) {
    return <Globe className="browser-tab-favicon" size={16} strokeWidth={1.8} />;
  }
  return (
    <img
      alt=""
      className="browser-tab-favicon"
      draggable={false}
      key={favicon}
      onError={() => setFailedFavicon(favicon)}
      referrerPolicy="no-referrer"
      src={favicon}
    />
  );
}

/** 读取主题令牌的计算色；原生标题栏只接受具体颜色，不能读 CSS 变量引用。 */
function resolveTokenColor(token: string): string | undefined {
  const probe = document.createElement("span");
  probe.style.position = "fixed";
  probe.style.visibility = "hidden";
  probe.style.color = `var(${token})`;
  document.documentElement.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return opaqueColor(color);
}

/** 去掉 alpha：原生标题栏颜色不参与应用的 --fade 透明度。 */
function opaqueColor(color: string): string | undefined {
  const match = /^rgba?\(([^)]+)\)$/i.exec(color);
  if (!match) return color || undefined;
  const [red, green, blue] = (match[1] ?? "").split(/[,\s/]+/).filter(Boolean);
  return red && green && blue ? `rgb(${red}, ${green}, ${blue})` : undefined;
}

/**
 * 浏览器外壳渲染器：原生 WebContentsView 占据下方区域，这里只画页签条与工具栏。
 * 布局参考普通浏览器：页签条 → 导航键 + 地址栏 → 页面区域。
 */
export function BrowserWindowApp({ bridge }: BrowserWindowAppProps) {
  const platform = bridge ?? (globalThis as { answra?: DesktopBridge }).answra;
  const [state, setState] = useState<BrowserWindowState | null>(null);
  const [tabs, setTabs] = useState<BrowserTabsState | null>(null);
  // 地址栏草稿：null 表示跟随已提交地址。用户一输入就只由草稿驱动，
  // 避免页面内跳转/重定向把正在输入的文本覆盖掉（和 Chrome 一致）。
  const [addressDraft, setAddressDraft] = useState<string | null>(null);
  const [fullscreenBlocked, setFullscreenBlocked] = useState(false);
  const [dragTabId, setDragTabId] = useState<BrowserTabId | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const chromeRef = useRef<HTMLElement | null>(null);
  // 独立窗口没有外观控制器，外观偏好只在挂载时读一次；每次渲染新建对象会让
  // useAppTheme 的令牌写入 effect 反复执行（地址栏每敲一个字都重写 :root）。
  const colorGroups = useMemo(loadColorGroups, []);
  useAppTheme(undefined, { ambientFollow: false, colorGroups });

  useEffect(() => {
    const stopState = platform?.onBrowserState?.((next) => setState(next));
    const stopTabs = platform?.onBrowserTabs?.((next) => setTabs(next));
    platform?.requestBrowserState?.();
    return () => {
      stopState?.();
      stopTabs?.();
    };
  }, [platform]);

  // chrome 高度由 DOM 实际布局决定：新增查找条、下载栏时不必再改共享常量。
  useEffect(() => {
    const element = chromeRef.current;
    if (!element) return;
    const report = () => {
      platform?.setBrowserChromeInsets?.({
        top: Math.ceil(element.getBoundingClientRect().height),
        bottom: 0,
        left: 0,
        right: 0,
      });
    };
    report();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => observer.disconnect();
  }, [platform]);

  // 原生窗口控件由系统绘制，颜色必须跟随当前主题；只读计算后的颜色，不解析令牌。
  useEffect(() => {
    const root = document.documentElement;
    const report = () => {
      const color = resolveTokenColor("--panel");
      const symbolColor = resolveTokenColor("--ink");
      if (!color || !symbolColor) return;
      platform?.setBrowserTitleBarTheme?.({ color, symbolColor });
    };
    report();
    const observer = new MutationObserver(report);
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme", "style"] });
    return () => observer.disconnect();
  }, [platform]);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmed = address.trim();
    if (!trimmed) return;
    const resolved = resolveBrowserAddress(trimmed);
    if (!resolved) return;
    // 提交后交还给「已提交地址」这一唯一来源；搜索词开新标签页、网址在当前标签导航。
    setAddressDraft(null);
    if (isBrowserSearchUrl(resolved)) {
      platform?.newBrowserTab?.(resolved);
    } else platform?.navigateBrowser?.(resolved);
  }

  async function toggleFullscreen(): Promise<void> {
    const result = await platform?.toggleBrowserFullscreen?.();
    setFullscreenBlocked(result?.blocked ?? false);
  }

  // 拖拽结束的出口（dragEnd、标签落点、标签条空白落点、外壳兜底）共用，避免状态残留。
  function resetDrag(): void {
    setDragTabId(null);
    setDropIndex(null);
  }

  const tabCount = tabs?.tabs.length ?? 0;
  const committedUrl = state?.url ?? "";
  const address = addressDraft ?? committedUrl;
  // 安全标识跟随已提交页面，而不是地址栏里还没回车的草稿。
  const secure = committedUrl.toLowerCase().startsWith("https://");

  return (
    <main
      className="browser-window-root"
      onDragOver={(event) => {
        // 标签拖拽只在 chrome 内排序；阻止默认处理，避免松手时把标签 id 当文本导航整个外壳。
        if (dragTabId !== null) event.preventDefault();
      }}
      onDrop={(event) => {
        if (dragTabId === null) return;
        event.preventDefault();
        resetDrag();
      }}
      ref={chromeRef}
    >
      <nav aria-label="标签页" className="browser-tabstrip">
        {/* biome-ignore lint/a11y/noStaticElementInteractions: 容器只承接标签拖拽的空白落点，交互由内部标签按钮承载。 */}
        <div
          className="browser-tabs"
          onDragOver={(event) => {
            // 落在标签之间的空白处：显示为「移到最后」，由容器统一处理。
            if (dragTabId === null) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setDropIndex(null);
          }}
          onDrop={(event) => {
            if (dragTabId === null) return;
            event.preventDefault();
            platform?.moveBrowserTab?.(dragTabId, Math.max(0, tabCount - 1));
            resetDrag();
          }}
        >
          {tabs?.tabs.map((tab, index) => {
            const label = tabLabel(tab);
            const active = tab.tabId === tabs.activeTabId;
            return (
              // biome-ignore lint/a11y/noStaticElementInteractions: 选择/关闭由内部按钮承载；容器只补中键、右键与拖拽等浏览器手势。
              <div
                className="browser-tab"
                data-active={active}
                data-dragging={dragTabId === tab.tabId}
                data-drop={dropIndex === index && dragTabId !== null && dragTabId !== tab.tabId}
                draggable
                key={tab.tabId}
                onAuxClick={(event) => {
                  // 中键关闭是 Chrome 用户的肌肉记忆；只认 button === 1。
                  if (event.button !== 1) return;
                  event.preventDefault();
                  platform?.closeBrowserTab?.(tab.tabId);
                }}
                onContextMenu={(event) => {
                  // 原生菜单不会被页面 view 盖住，位置由主进程按鼠标决定。
                  event.preventDefault();
                  platform?.showBrowserTabMenu?.(tab.tabId);
                }}
                onDragEnd={() => resetDrag()}
                onDragOver={(event) => {
                  if (dragTabId === null) return;
                  event.preventDefault();
                  // 标签自己处理落点，别再让容器把高亮清回「末尾」。
                  event.stopPropagation();
                  event.dataTransfer.dropEffect = "move";
                  setDropIndex(index);
                }}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", tab.tabId);
                  setDragTabId(tab.tabId);
                }}
                onDrop={(event) => {
                  // 与 dragover 同条件：只有内部标签拖拽归我们处理，外部拖放交回默认行为。
                  if (dragTabId === null) return;
                  event.preventDefault();
                  // 阻止冒泡到 .browser-tabs，避免同一次拖放被再按「移到末尾」处理一次。
                  event.stopPropagation();
                  platform?.moveBrowserTab?.(dragTabId, index);
                  resetDrag();
                }}
              >
                <SurfaceButton
                  aria-current={active ? "page" : undefined}
                  className="browser-tab-select"
                  onClick={() => platform?.selectBrowserTab?.(tab.tabId)}
                  size="sm"
                  title={tab.url || label}
                  variant="quiet"
                >
                  <BrowserTabFavicon favicon={tab.favicon} loading={tab.loading} />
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
          size="md"
          variant="quiet"
        />
      </nav>
      <form className="browser-toolbar" onSubmit={submit}>
        <div className="browser-nav-buttons">
          <IconButton
            icon={ArrowLeft}
            label="后退"
            onClick={() => platform?.browserBack?.()}
            size="md"
            variant="quiet"
          />
          <IconButton
            icon={ArrowRight}
            label="前进"
            onClick={() => platform?.browserForward?.()}
            size="md"
            variant="quiet"
          />
          <IconButton
            icon={RotateCw}
            label="刷新"
            onClick={() => platform?.browserReload?.()}
            size="md"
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
            onBlur={() => {
              // 没提交就离开地址栏时回到当前页面地址，和 Chrome 一致。
              setAddressDraft(null);
            }}
            onChange={(event) => setAddressDraft(event.target.value)}
            onFocus={(event) => event.currentTarget.select()}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              setAddressDraft(null);
              event.currentTarget.blur();
            }}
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
          size="md"
          variant="quiet"
        />
        <IconButton
          icon={X}
          label="关闭浏览器面板"
          onClick={() => platform?.closeBrowserWindow?.()}
          size="md"
          variant="quiet"
        />
      </form>
    </main>
  );
}
