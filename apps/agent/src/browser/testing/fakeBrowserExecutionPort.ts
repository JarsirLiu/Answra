/**
 * 内存版执行端口，供 agent 单测与后续切片使用：不触 Electron、不触 CDP。
 * 只模拟标签生命周期、导航与只读快照，不模拟滚动、表单或页面脚本。
 */
import {
  type BrowserPageSnapshot,
  type BrowserTabId,
  parseBrowserTabId,
} from "@answra/shared/schema";
import type { BrowserExecutionPort, BrowserTabDescriptor } from "../ports/browserExecutionPort";
import { buildBrowserPageSnapshot } from "../snapshot/buildBrowserPageSnapshot";
import type { BrowserPageProbe } from "../snapshot/probe";

export interface FakeBrowserExecutionPort extends BrowserExecutionPort {
  /** 测试用：覆盖标签的标题、正文与元素；URL 仍走 navigate。 */
  setProbe(tabId: BrowserTabId, probe: BrowserPageProbe): void;
  /** 测试用：记录 click/fill 调用，断言工具确实按 ref 执行。 */
  readonly actions: readonly { kind: "click" | "fill"; ref: string; value?: string }[];
}

interface FakeTab {
  url: string;
  generation: number;
  probe: BrowserPageProbe;
}

/** 空探测结果：标题、正文与元素都为空。 */
export const EMPTY_BROWSER_PAGE_PROBE: BrowserPageProbe = { title: "", text: "", elements: [] };

export function createFakeBrowserExecutionPort(): FakeBrowserExecutionPort {
  const tabs = new Map<BrowserTabId, FakeTab>();
  const order: BrowserTabId[] = [];
  const actions: { kind: "click" | "fill"; ref: string; value?: string }[] = [];
  let active: BrowserTabId | undefined;
  let ordinal = 0;

  function requireTab(tabId: BrowserTabId): FakeTab {
    const tab = tabs.get(tabId);
    if (!tab) throw new Error(`unknown browser tab: ${tabId}`);
    return tab;
  }

  function openTab(url?: string): Promise<BrowserTabId> {
    ordinal += 1;
    const tabId = parseBrowserTabId(`tab_fake-${ordinal}`);
    tabs.set(tabId, { url: url ?? "", generation: 0, probe: EMPTY_BROWSER_PAGE_PROBE });
    order.push(tabId);
    active = tabId;
    return Promise.resolve(tabId);
  }

  return {
    listTabs: async (): Promise<readonly BrowserTabDescriptor[]> =>
      order.map((tabId): BrowserTabDescriptor => {
        const tab = requireTab(tabId);
        return {
          tabId,
          title: tab.probe.title,
          url: tab.url,
          residency: tabId === active ? "active" : "background",
        };
      }),
    openTab,
    closeTab: (tabId) => {
      requireTab(tabId);
      tabs.delete(tabId);
      const index = order.indexOf(tabId);
      if (index >= 0) order.splice(index, 1);
      if (active === tabId) active = order[0];
    },
    selectTab: (tabId) => {
      requireTab(tabId);
      active = tabId;
    },
    navigate: async (tabId, url) => {
      requireTab(tabId).url = url;
      return takeSnapshot(tabId);
    },
    snapshot: (tabId) => takeSnapshot(tabId),
    click: async (tabId, ref, label) => {
      verifyRef(requireTab(tabId), ref, label);
      actions.push({ kind: "click", ref });
      return takeSnapshot(tabId);
    },
    fill: async (tabId, ref, value, label) => {
      verifyRef(requireTab(tabId), ref, label);
      actions.push({ kind: "fill", ref, value });
      return takeSnapshot(tabId);
    },
    setProbe: (tabId, probe) => {
      requireTab(tabId).probe = probe;
    },
    actions,
  };

  async function takeSnapshot(tabId: BrowserTabId): Promise<BrowserPageSnapshot> {
    const tab = requireTab(tabId);
    tab.generation += 1;
    const built = buildBrowserPageSnapshot({
      tabId,
      generation: tab.generation,
      url: tab.url,
      probe: tab.probe,
    });
    if (!built.ok) throw new Error(`fake probe rejected: ${built.reason}`);
    return Promise.resolve(built.snapshot);
  }
}

/** 校验 ref 落在当前快照的元素数内，并复核调用方携带的标签。 */
function verifyRef(tab: FakeTab, ref: string, label: string | undefined): void {
  const index = Number(ref.slice(1)) - 1;
  if (!Number.isInteger(index) || index < 0 || index >= tab.probe.elements.length) {
    throw new Error(`unknown browser ref: ${ref}`);
  }
  if (label === undefined) return;
  const element = tab.probe.elements[index];
  if (element === undefined || element.label !== label) {
    throw new Error(`browser ref label mismatch: ${ref}`);
  }
}
