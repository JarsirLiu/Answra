/**
 * 平台无关的浏览器执行端口。切片 3 增加按快照 ref 的 click / fill；仍不做 evaluate、
 * 截图、坐标点击，也没有审批（见 `2026-11-29-browser-agent-tools.md`）。
 *
 * desktop 用 Electron `webContents` / debugger 实现；agent 与未来宿主只认识这个接口。
 * 实现方负责拒绝非法操作（未知标签、失效 ref）并抛出普通 `Error`，核心不解释平台错误码。
 * click / fill 返回动作后的新快照，让模型一次工具调用就能得到下一次观察。
 */
import type { BrowserPageSnapshot, BrowserScreenshot, BrowserTabId } from "@answra/shared/schema";
import type { BrowserTabResidency } from "../tabs/tabLayout";

/** 标签条与模型都只需要的标签事实；不含页面正文。 */
export interface BrowserTabDescriptor {
  readonly tabId: BrowserTabId;
  readonly title: string;
  readonly url: string;
  readonly residency: BrowserTabResidency;
}

export interface BrowserExecutionPort {
  listTabs(): Promise<readonly BrowserTabDescriptor[]>;
  /** 未给地址时打开空白页；达到上限由实现方拒绝。 */
  openTab(url?: string): Promise<BrowserTabId>;
  /** 关闭标签；关闭最后一个标签的窗口行为由实现方决定。 */
  closeTab(tabId: BrowserTabId): void;
  /** 切换活动标签；挂起标签由实现方先恢复。 */
  selectTab(tabId: BrowserTabId): void;
  /** 只接受 http/https 地址；非法地址由实现方拒绝，返回导航后的新快照。 */
  navigate(tabId: BrowserTabId, url: string): Promise<BrowserPageSnapshot>;
  /** 只读抓取；页面销毁或 CDP 失败时 reject。 */
  snapshot(tabId: BrowserTabId): Promise<BrowserPageSnapshot>;
  /** 按快照 ref 点击；标签与快照不符时拒绝，返回动作后的新快照。 */
  click(tabId: BrowserTabId, ref: string, label?: string): Promise<BrowserPageSnapshot>;
  /** 按快照 ref 填写；标签与快照不符时拒绝，返回动作后的新快照。 */
  fill(
    tabId: BrowserTabId,
    ref: string,
    value: string,
    label?: string,
  ): Promise<BrowserPageSnapshot>;
  /** 页面内 JS 求值；脚本只在页面沙盒执行，拿不到 Node 能力。 */
  evaluate(tabId: BrowserTabId, script: string): Promise<unknown>;
  /** 指定标签截图；返回 base64 jpeg 与像素尺寸。 */
  screenshot(tabId: BrowserTabId, fullPage?: boolean): Promise<BrowserScreenshot>;
}
