import { parseBrowserTabId } from "@answra/shared/schema";
import { describe, expect, it } from "vitest";
import {
  activateBrowserTab,
  activeTabId,
  addBrowserTab,
  type BrowserTabLayout,
  type BrowserTabResidency,
  type BrowserTabRuleResult,
  closeBrowserTab,
  findSuspendableTab,
  moveBrowserTab,
  resumeBrowserTab,
  suspendBrowserTab,
} from "../../src/browser";

function tab(id: string, residency: BrowserTabResidency) {
  return { tabId: parseBrowserTabId(id), residency };
}

function layoutOf(count: number, activeIndex = 0): BrowserTabLayout {
  return Array.from({ length: count }, (_, index) =>
    tab(`tab_${index + 1}`, index === activeIndex ? "active" : "background"),
  );
}

function accepted(result: BrowserTabRuleResult): BrowserTabLayout {
  if (!result.ok) throw new Error(`expected ok, got ${result.reason}`);
  return result.tabs;
}

describe("browser tab residency rules", () => {
  it("activates the new tab and demotes the previous one", () => {
    const tabs = accepted(addBrowserTab(layoutOf(2), parseBrowserTabId("tab_3")));

    expect(tabs.map((slot) => slot.residency)).toEqual(["background", "background", "active"]);
    expect(activeTabId(tabs)).toBe("tab_3");
  });

  it("rejects duplicate ids and the ninth tab", () => {
    expect(addBrowserTab(layoutOf(1), parseBrowserTabId("tab_1"))).toEqual({
      ok: false,
      reason: "tab-already-open",
    });
    expect(addBrowserTab(layoutOf(8), parseBrowserTabId("tab_9"))).toEqual({
      ok: false,
      reason: "tab-limit-reached",
    });
  });

  it("keeps suspended tabs suspended when another tab activates", () => {
    const tabs = [tab("tab_1", "active"), tab("tab_2", "suspended"), tab("tab_3", "background")];

    const next = accepted(activateBrowserTab(tabs, parseBrowserTabId("tab_3")));

    expect(next.map((slot) => slot.residency)).toEqual(["background", "suspended", "active"]);
  });

  it("refuses to activate a suspended tab before it resumes", () => {
    const tabs = [tab("tab_1", "active"), tab("tab_2", "suspended")];

    expect(activateBrowserTab(tabs, parseBrowserTabId("tab_2"))).toEqual({
      ok: false,
      reason: "tab-suspended",
    });
    expect(activateBrowserTab(tabs, parseBrowserTabId("tab_9"))).toEqual({
      ok: false,
      reason: "tab-not-found",
    });
  });

  it("treats reactivating the active tab as a no-op", () => {
    const tabs = layoutOf(2);

    expect(accepted(activateBrowserTab(tabs, parseBrowserTabId("tab_1")))).toBe(tabs);
  });

  it("closes a background tab without changing the active one", () => {
    const tabs = [tab("tab_1", "active"), tab("tab_2", "background")];

    const next = accepted(closeBrowserTab(tabs, parseBrowserTabId("tab_2")));

    expect(next.map((slot) => slot.tabId)).toEqual(["tab_1"]);
    expect(activeTabId(next)).toBe("tab_1");
  });

  it("activates the next tab after closing the active one", () => {
    const tabs = [tab("tab_1", "active"), tab("tab_2", "background")];

    const next = accepted(closeBrowserTab(tabs, parseBrowserTabId("tab_1")));

    expect(activeTabId(next)).toBe("tab_2");
  });

  it("falls back to the previous tab and skips suspended neighbors", () => {
    const tabs = [tab("tab_1", "background"), tab("tab_2", "suspended"), tab("tab_3", "active")];

    expect(activeTabId(accepted(closeBrowserTab(tabs, parseBrowserTabId("tab_3"))))).toBe("tab_1");

    const previous = [tab("tab_1", "background"), tab("tab_2", "active")];
    expect(activeTabId(accepted(closeBrowserTab(previous, parseBrowserTabId("tab_2"))))).toBe(
      "tab_1",
    );

    const allSuspended = [tab("tab_1", "active"), tab("tab_2", "suspended")];
    expect(activeTabId(accepted(closeBrowserTab(allSuspended, parseBrowserTabId("tab_1"))))).toBe(
      undefined,
    );
  });

  it("allows an empty layout when the last tab closes", () => {
    const next = accepted(closeBrowserTab(layoutOf(1), parseBrowserTabId("tab_1")));

    expect(next).toEqual([]);
    expect(activeTabId(next)).toBeUndefined();
  });

  it("rejects closing an unknown tab", () => {
    expect(closeBrowserTab(layoutOf(1), parseBrowserTabId("tab_9"))).toEqual({
      ok: false,
      reason: "tab-not-found",
    });
  });

  it("reorders tabs without changing residency", () => {
    const tabs = [tab("tab_1", "background"), tab("tab_2", "active"), tab("tab_3", "background")];

    const next = accepted(moveBrowserTab(tabs, parseBrowserTabId("tab_1"), 2));

    expect(next.map((slot) => slot.tabId)).toEqual(["tab_2", "tab_3", "tab_1"]);
    expect(activeTabId(next)).toBe("tab_2");
    expect(next.map((slot) => slot.residency)).toEqual(["active", "background", "background"]);
  });

  it("moves a later tab before an earlier one", () => {
    const tabs = layoutOf(3);

    const next = accepted(moveBrowserTab(tabs, parseBrowserTabId("tab_3"), 0));

    expect(next.map((slot) => slot.tabId)).toEqual(["tab_3", "tab_1", "tab_2"]);
  });

  it("treats moving a tab onto itself as a no-op", () => {
    const tabs = layoutOf(2);

    expect(accepted(moveBrowserTab(tabs, parseBrowserTabId("tab_2"), 1))).toBe(tabs);
  });

  it("rejects unknown tabs and out-of-range target indexes", () => {
    const tabs = layoutOf(2);

    expect(moveBrowserTab(tabs, parseBrowserTabId("tab_9"), 0)).toEqual({
      ok: false,
      reason: "tab-not-found",
    });
    expect(moveBrowserTab(tabs, parseBrowserTabId("tab_1"), 2)).toEqual({
      ok: false,
      reason: "tab-index-out-of-range",
    });
    expect(moveBrowserTab(tabs, parseBrowserTabId("tab_1"), -1)).toEqual({
      ok: false,
      reason: "tab-index-out-of-range",
    });
    expect(moveBrowserTab(tabs, parseBrowserTabId("tab_1"), 0.5)).toEqual({
      ok: false,
      reason: "tab-index-out-of-range",
    });
  });

  it("suspends only unprotected background tabs", () => {
    const tabs = [tab("tab_1", "active"), tab("tab_2", "background")];

    expect(suspendBrowserTab(tabs, parseBrowserTabId("tab_1"))).toEqual({
      ok: false,
      reason: "tab-active",
    });
    expect(
      suspendBrowserTab(tabs, parseBrowserTabId("tab_2"), new Set([parseBrowserTabId("tab_2")])),
    ).toEqual({ ok: false, reason: "tab-protected" });

    const next = accepted(suspendBrowserTab(tabs, parseBrowserTabId("tab_2")));
    expect(next[1]?.residency).toBe("suspended");
    expect(accepted(suspendBrowserTab(next, parseBrowserTabId("tab_2")))).toBe(next);
  });

  it("resumes only suspended tabs", () => {
    const tabs = [tab("tab_1", "active"), tab("tab_2", "suspended")];

    expect(accepted(resumeBrowserTab(tabs, parseBrowserTabId("tab_2")))[1]?.residency).toBe(
      "background",
    );
    expect(resumeBrowserTab(tabs, parseBrowserTabId("tab_1"))).toEqual({
      ok: false,
      reason: "tab-not-suspended",
    });
  });

  it("picks the first unprotected background tab for eviction", () => {
    const tabs = [
      tab("tab_1", "active"),
      tab("tab_2", "background"),
      tab("tab_3", "background"),
      tab("tab_4", "suspended"),
    ];
    const protectedIds = new Set([parseBrowserTabId("tab_2")]);

    expect(findSuspendableTab(tabs, protectedIds)).toBe("tab_3");
    expect(findSuspendableTab(tabs)).toBe("tab_2");
    expect(findSuspendableTab([tab("tab_1", "active")])).toBeUndefined();
  });
});
