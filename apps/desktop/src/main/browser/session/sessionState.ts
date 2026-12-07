/**
 * 浏览器会话的共享可变状态：标签条目、顺序、挂载与 content bounds。
 *
 * 单 owner 仍是 `browserSession`；本文件只定义状态形状与初始值，
 * 让标签事件、视图挂载与工具命令模块复用同一份事实，而不是各持一半。
 */
import type { BrowserTabLayout } from "@answra/agent";
import type { BrowserChromeInsets, BrowserTabId } from "@answra/shared";
import type { TabEntry } from "./tabEntry";

export interface BrowserSessionState {
  readonly entries: Map<BrowserTabId, TabEntry>;
  layout: BrowserTabLayout;
  mountedTabId?: BrowserTabId;
  contentBounds: { width: number; height: number };
  chromeInsets: BrowserChromeInsets;
  /** 标签 id 的分配序号；只单调递增，不回填已关闭的编号。 */
  ordinal: number;
  disposed: boolean;
}

export function createSessionState(initialInsets: BrowserChromeInsets): BrowserSessionState {
  return {
    entries: new Map(),
    layout: [],
    contentBounds: { width: 0, height: 0 },
    chromeInsets: initialInsets,
    ordinal: 0,
    disposed: false,
  };
}
