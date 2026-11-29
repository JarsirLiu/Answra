import { describe, expect, it } from "vitest";
import { createFakeBrowserExecutionPort } from "../../src/browser";

describe("fake browser execution port", () => {
  it("keeps one active tab and demotes the previous one", async () => {
    const port = createFakeBrowserExecutionPort();
    const first = await port.openTab("https://a.test/");
    const second = await port.openTab();

    expect((await port.listTabs()).map((tab) => [tab.tabId, tab.residency])).toEqual([
      [first, "background"],
      [second, "active"],
    ]);

    port.selectTab(first);
    expect((await port.listTabs())[0]?.residency).toBe("active");
  });

  it("navigates and snapshots with a per-tab generation", async () => {
    const port = createFakeBrowserExecutionPort();
    const tabId = await port.openTab("https://a.test/");
    port.setProbe(tabId, { title: "A", text: "正文", elements: [{ tag: "button", label: "Go" }] });
    await port.navigate(tabId, "https://b.test/");

    const first = await port.snapshot(tabId);
    const second = await port.snapshot(tabId);

    expect(first).toMatchObject({ tabId, url: "https://b.test/", title: "A", text: "正文" });
    // navigate 本身返回一张导航后的快照，因此后续抓取从 2 开始。
    expect([first.generation, second.generation]).toEqual([2, 3]);
    expect(second.elements[0]?.ref).toBe("e1");
  });

  it("activates the remaining tab after closing the active one", async () => {
    const port = createFakeBrowserExecutionPort();
    const first = await port.openTab();
    const second = await port.openTab();

    port.closeTab(second);

    expect((await port.listTabs()).map((tab) => [tab.tabId, tab.residency])).toEqual([
      [first, "active"],
    ]);

    port.closeTab(first);
    expect(await port.listTabs()).toEqual([]);
  });

  it("rejects operations on closed tabs", async () => {
    const port = createFakeBrowserExecutionPort();
    const tabId = await port.openTab();
    port.closeTab(tabId);

    expect(() => port.selectTab(tabId)).toThrow("unknown browser tab");
    await expect(port.snapshot(tabId)).rejects.toThrow("unknown browser tab");
  });

  it("records click/fill by ref and rejects a label mismatch", async () => {
    const port = createFakeBrowserExecutionPort();
    const tabId = await port.openTab("https://a.test/");
    port.setProbe(tabId, {
      title: "A",
      text: "正文",
      elements: [
        { tag: "input", label: "搜索" },
        { tag: "button", label: "提交" },
      ],
    });

    await port.click(tabId, "e2", "提交");
    const afterFill = await port.fill(tabId, "e1", "Answra", "搜索");

    expect(port.actions).toEqual([
      { kind: "click", ref: "e2" },
      { kind: "fill", ref: "e1", value: "Answra" },
    ]);
    expect(afterFill.generation).toBeGreaterThan(0);
    await expect(port.fill(tabId, "e1", "x", "错误的标签")).rejects.toThrow("label mismatch");
  });
});
