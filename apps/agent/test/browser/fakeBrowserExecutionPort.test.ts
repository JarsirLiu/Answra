import { describe, expect, it } from "vitest";
import { createFakeBrowserExecutionPort } from "../../src/browser";

describe("fake browser execution port", () => {
  it("keeps one active tab and demotes the previous one", () => {
    const port = createFakeBrowserExecutionPort();
    const first = port.openTab("https://a.test/");
    const second = port.openTab();

    expect(port.listTabs().map((tab) => [tab.tabId, tab.residency])).toEqual([
      [first, "background"],
      [second, "active"],
    ]);

    port.selectTab(first);
    expect(port.listTabs()[0]?.residency).toBe("active");
  });

  it("navigates and snapshots with a per-tab generation", async () => {
    const port = createFakeBrowserExecutionPort();
    const tabId = port.openTab("https://a.test/");
    port.setProbe(tabId, { title: "A", text: "正文", elements: [{ tag: "button", label: "Go" }] });
    port.navigate(tabId, "https://b.test/");

    const first = await port.snapshot(tabId);
    const second = await port.snapshot(tabId);

    expect(first).toMatchObject({ tabId, url: "https://b.test/", title: "A", text: "正文" });
    expect([first.generation, second.generation]).toEqual([1, 2]);
    expect(second.elements[0]?.ref).toBe("e1");
  });

  it("activates the remaining tab after closing the active one", () => {
    const port = createFakeBrowserExecutionPort();
    const first = port.openTab();
    const second = port.openTab();

    port.closeTab(second);

    expect(port.listTabs().map((tab) => [tab.tabId, tab.residency])).toEqual([[first, "active"]]);

    port.closeTab(first);
    expect(port.listTabs()).toEqual([]);
  });

  it("rejects operations on closed tabs", async () => {
    const port = createFakeBrowserExecutionPort();
    const tabId = port.openTab();
    port.closeTab(tabId);

    expect(() => port.selectTab(tabId)).toThrow("unknown browser tab");
    await expect(port.snapshot(tabId)).rejects.toThrow("unknown browser tab");
  });
});
