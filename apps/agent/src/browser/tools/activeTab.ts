/** 浏览器工具共同的活动标签解析：只信端口返回的 residency，不靠 URL 或序号猜。 */
import type { BrowserTabId } from "@answra/shared/schema";
import type { BrowserExecutionPort } from "../ports/browserExecutionPort";

export async function requireActiveTab(port: BrowserExecutionPort): Promise<BrowserTabId> {
  const tabs = await port.listTabs();
  const active = tabs.find((tab) => tab.residency === "active");
  if (active === undefined) throw new Error("browser-no-active-tab: 浏览器没有活动标签页");
  return active.tabId;
}
