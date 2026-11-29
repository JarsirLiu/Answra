/**
 * 平台无关的浏览器执行端口。切片 2 只有只读子集：没有 click / fill / evaluate，
 * 也没有审批，动作执行属于切片 3 且另立决策。
 *
 * desktop 用 Electron `webContents` / debugger 实现；agent 与未来宿主只认识这个接口。
 * 实现方负责拒绝非法操作（未知标签、超出上限）并抛出普通 `Error`，核心不解释平台错误码。
 */
import type { BrowserPageSnapshot, BrowserTabId } from "@answra/shared/schema";
import type { BrowserTabResidency } from "../tabs/tabLayout";

/** 标签条与模型都只需要的标签事实；不含页面正文。 */
export interface BrowserTabDescriptor {
  readonly tabId: BrowserTabId;
  readonly title: string;
  readonly url: string;
  readonly residency: BrowserTabResidency;
}

export interface BrowserExecutionPort {
  listTabs(): readonly BrowserTabDescriptor[];
  /** 未给地址时打开空白页；达到上限由实现方拒绝。 */
  openTab(url?: string): BrowserTabId;
  /** 关闭标签；关闭最后一个标签的窗口行为由实现方决定。 */
  closeTab(tabId: BrowserTabId): void;
  /** 切换活动标签；挂起标签由实现方先恢复。 */
  selectTab(tabId: BrowserTabId): void;
  /** 只接受 http/https 地址；非法地址由实现方拒绝。 */
  navigate(tabId: BrowserTabId, url: string): void;
  /** 只读抓取；页面销毁或 CDP 失败时 reject。 */
  snapshot(tabId: BrowserTabId): Promise<BrowserPageSnapshot>;
}
