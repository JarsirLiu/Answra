import {
  BROWSER_TOOLBAR_HEIGHT,
  type BrowserWindowState,
  type DesktopBridge,
} from "@answra/shared";
import { ArrowLeft, ArrowRight, Maximize2, Minimize2, RotateCw, X } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { IconButton } from "../components/controls/IconButton";
import { loadColorGroups, useAppTheme } from "../theme";
import "./BrowserWindow.css";

interface BrowserWindowAppProps {
  /** 桌面平台桥；默认使用 preload 注入的 window.answra，测试可注入 mock。 */
  bridge?: DesktopBridge;
}

/** 浏览器浮窗的工具栏渲染器：原生 WebContentsView 占据下方区域，这里只画控件。 */
export function BrowserWindowApp({ bridge }: BrowserWindowAppProps) {
  const platform = bridge ?? (globalThis as { answra?: DesktopBridge }).answra;
  const [state, setState] = useState<BrowserWindowState | null>(null);
  const [address, setAddress] = useState("");
  const [fullscreenBlocked, setFullscreenBlocked] = useState(false);
  useAppTheme(undefined, { ambientFollow: false, colorGroups: loadColorGroups() });

  useEffect(() => {
    const unsubscribe = platform?.onBrowserState?.((next) => setState(next));
    platform?.requestBrowserState?.();
    return unsubscribe;
  }, [platform]);

  useEffect(() => {
    setAddress(state?.url ?? "");
  }, [state?.url]);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmed = address.trim();
    if (trimmed) platform?.navigateBrowser?.(trimmed);
  }

  async function toggleFullscreen(): Promise<void> {
    const result = await platform?.toggleBrowserFullscreen?.();
    setFullscreenBlocked(result?.blocked ?? false);
  }

  return (
    <main className="browser-window-root" style={{ height: BROWSER_TOOLBAR_HEIGHT }}>
      <form className="browser-toolbar" onSubmit={submit}>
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
        <IconButton
          icon={state?.fullscreen ? Minimize2 : Maximize2}
          label={state?.fullscreen ? "退出全屏" : "进入全屏"}
          onClick={() => void toggleFullscreen()}
          size="sm"
          variant="quiet"
        />
        <input
          aria-label="地址栏"
          className="browser-address surface-interactive"
          onChange={(event) => setAddress(event.target.value)}
          placeholder="输入网址"
          spellCheck={false}
          value={address}
        />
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
