/**
 * 标签页驻留状态机的纯规则。
 *
 * 只描述「一个窗口里哪些标签活跃 / 后台 / 挂起」，不持有 webContents、不分配
 * TabId、不复制 desktop 的加载与媒体事实。desktop 是标签生命周期的唯一 writer；
 * 受保护集合（加载中、媒体播放、操作/捕获在途）由 desktop 传入，核心不猜测。
 */
import { BROWSER_TAB_MAX_COUNT, type BrowserTabId } from "@answra/shared/schema";

export const BROWSER_TAB_RESIDENCIES = ["active", "background", "suspended"] as const;

/** `active` 挂载可见且唯一；`background` 保留页面；`suspended` 已释放但可恢复。 */
export type BrowserTabResidency = (typeof BROWSER_TAB_RESIDENCIES)[number];

/** 窗口内单个标签的驻留事实；数组顺序即标签条顺序。 */
export interface BrowserTabSlot {
  readonly tabId: BrowserTabId;
  readonly residency: BrowserTabResidency;
}

export type BrowserTabLayout = readonly BrowserTabSlot[];

/** 纯规则拒绝原因；desktop 负责翻译成用户可见结果。 */
export type BrowserTabRuleError =
  | "tab-not-found"
  | "tab-already-open"
  | "tab-limit-reached"
  | "tab-active"
  | "tab-suspended"
  | "tab-not-suspended"
  | "tab-protected"
  | "tab-index-out-of-range";

export type BrowserTabRuleResult =
  | { readonly ok: true; readonly tabs: BrowserTabLayout }
  | { readonly ok: false; readonly reason: BrowserTabRuleError };

const NO_PROTECTED_TABS: ReadonlySet<BrowserTabId> = new Set();

/** 当前挂载的标签；空布局或全部挂起时没有。 */
export function activeTabId(tabs: BrowserTabLayout): BrowserTabId | undefined {
  return tabs.find((tab) => tab.residency === "active")?.tabId;
}

/** 新标签成为唯一 active，原 active 降为 background；挂起标签保持挂起。 */
export function addBrowserTab(tabs: BrowserTabLayout, tabId: BrowserTabId): BrowserTabRuleResult {
  if (tabs.some((tab) => tab.tabId === tabId)) return reject("tab-already-open");
  if (tabs.length >= BROWSER_TAB_MAX_COUNT) return reject("tab-limit-reached");
  return accept([...tabs.map(demoteActive), { tabId, residency: "active" }]);
}

/** 选择标签；挂起标签必须先 resume，不能直接激活。 */
export function activateBrowserTab(
  tabs: BrowserTabLayout,
  tabId: BrowserTabId,
): BrowserTabRuleResult {
  const target = tabs.find((tab) => tab.tabId === tabId);
  if (!target) return reject("tab-not-found");
  if (target.residency === "active") return accept(tabs);
  if (target.residency === "suspended") return reject("tab-suspended");
  return accept(
    tabs.map(
      (tab): BrowserTabSlot =>
        tab.tabId === tabId ? { tabId, residency: "active" } : demoteActive(tab),
    ),
  );
}

/**
 * 关闭标签。关闭 active 时优先激活其后最近的非挂起标签，其次向前找；
 * 全部挂起或已无标签时布局可以没有 active，由 desktop 恢复或隐藏窗口。
 */
export function closeBrowserTab(tabs: BrowserTabLayout, tabId: BrowserTabId): BrowserTabRuleResult {
  const index = tabs.findIndex((tab) => tab.tabId === tabId);
  if (index < 0) return reject("tab-not-found");
  const closing = tabs[index];
  const remaining = tabs.filter((tab) => tab.tabId !== tabId);
  if (closing?.residency !== "active") return accept(remaining);

  const next = pickNeighbor(remaining, index);
  if (!next) return accept(remaining);
  return accept(
    remaining.map(
      (tab): BrowserTabSlot =>
        tab.tabId === next.tabId ? { tabId: next.tabId, residency: "active" } : tab,
    ),
  );
}

/**
 * 把标签移动到 `toIndex`（目标布局中的最终下标，0..length-1）。
 * 只改顺序，不改驻留；active 随槽位移动，仍保持唯一。
 */
export function moveBrowserTab(
  tabs: BrowserTabLayout,
  tabId: BrowserTabId,
  toIndex: number,
): BrowserTabRuleResult {
  const fromIndex = tabs.findIndex((tab) => tab.tabId === tabId);
  if (fromIndex < 0) return reject("tab-not-found");
  if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= tabs.length)
    return reject("tab-index-out-of-range");
  if (fromIndex === toIndex) return accept(tabs);
  const moving = tabs[fromIndex];
  if (!moving) return reject("tab-not-found");
  const rest = tabs.filter((tab) => tab.tabId !== tabId);
  rest.splice(toIndex, 0, moving);
  return accept(rest);
}

/** 挂起立即释放页面的标签；active 与受保护标签拒绝。重复挂起是幂等的。 */
export function suspendBrowserTab(
  tabs: BrowserTabLayout,
  tabId: BrowserTabId,
  protectedTabIds: ReadonlySet<BrowserTabId> = NO_PROTECTED_TABS,
): BrowserTabRuleResult {
  const target = tabs.find((tab) => tab.tabId === tabId);
  if (!target) return reject("tab-not-found");
  if (target.residency === "active") return reject("tab-active");
  if (target.residency === "suspended") return accept(tabs);
  if (protectedTabIds.has(tabId)) return reject("tab-protected");
  return accept(
    tabs.map(
      (tab): BrowserTabSlot => (tab.tabId === tabId ? { tabId, residency: "suspended" } : tab),
    ),
  );
}

/** 恢复挂起标签为 background；是否重新创建 webContents 由 desktop 决定。 */
export function resumeBrowserTab(
  tabs: BrowserTabLayout,
  tabId: BrowserTabId,
): BrowserTabRuleResult {
  const target = tabs.find((tab) => tab.tabId === tabId);
  if (!target) return reject("tab-not-found");
  if (target.residency !== "suspended") return reject("tab-not-suspended");
  return accept(
    tabs.map(
      (tab): BrowserTabSlot => (tab.tabId === tabId ? { tabId, residency: "background" } : tab),
    ),
  );
}

/** 最早的、未受保护的后台标签；没有可回收标签时返回 undefined。 */
export function findSuspendableTab(
  tabs: BrowserTabLayout,
  protectedTabIds: ReadonlySet<BrowserTabId> = NO_PROTECTED_TABS,
): BrowserTabId | undefined {
  return tabs.find((tab) => tab.residency === "background" && !protectedTabIds.has(tab.tabId))
    ?.tabId;
}

function demoteActive(tab: BrowserTabSlot): BrowserTabSlot {
  return tab.residency === "active" ? { tabId: tab.tabId, residency: "background" } : tab;
}

function pickNeighbor(tabs: BrowserTabLayout, closedIndex: number): BrowserTabSlot | undefined {
  const fromNext = tabs.slice(closedIndex).find((tab) => tab.residency !== "suspended");
  if (fromNext) return fromNext;
  return [...tabs.slice(0, closedIndex)].reverse().find((tab) => tab.residency !== "suspended");
}

function accept(tabs: BrowserTabLayout): BrowserTabRuleResult {
  return { ok: true, tabs };
}

function reject(reason: BrowserTabRuleError): BrowserTabRuleResult {
  return { ok: false, reason };
}
