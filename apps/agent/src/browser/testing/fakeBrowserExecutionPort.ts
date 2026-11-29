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
  let active: BrowserTabId | undefined;
  let ordinal = 0;

  function requireTab(tabId: BrowserTabId): FakeTab {
    const tab = tabs.get(tabId);
    if (!tab) throw new Error(`unknown browser tab: ${tabId}`);
    return tab;
  }

  function openTab(url?: string): BrowserTabId {
    ordinal += 1;
    const tabId = parseBrowserTabId(`tab_fake-${ordinal}`);
    tabs.set(tabId, { url: url ?? "", generation: 0, probe: EMPTY_BROWSER_PAGE_PROBE });
    order.push(tabId);
    active = tabId;
    return tabId;
  }

  return {
    listTabs: (): readonly BrowserTabDescriptor[] =>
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
    navigate: (tabId, url) => {
      requireTab(tabId).url = url;
    },
    snapshot: async (tabId): Promise<BrowserPageSnapshot> => {
      const tab = requireTab(tabId);
      tab.generation += 1;
      const built = buildBrowserPageSnapshot({
        tabId,
        generation: tab.generation,
        url: tab.url,
        probe: tab.probe,
      });
      if (!built.ok) throw new Error(`fake probe rejected: ${built.reason}`);
      return built.snapshot;
    },
    setProbe: (tabId, probe) => {
      requireTab(tabId).probe = probe;
    },
  };
}
