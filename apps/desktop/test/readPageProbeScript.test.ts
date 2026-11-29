// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READ_PAGE_PROBE_SCRIPT } from "../src/main/browser/cdp/readPageProbeScript";

interface ProbeResult {
  title: string;
  text: string;
  elements: readonly { tag: string; role?: string; label?: string }[];
}

const runProbe = new Function(`return ${READ_PAGE_PROBE_SCRIPT}`) as () => ProbeResult;

beforeEach(() => {
  document.body.innerHTML = "";
  document.title = "";
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    // 模拟 Chromium：零尺寸元素（含被隐藏祖先包裹的）不产生布局盒。
    const hiddenByAncestor = this.closest(
      '[style*="display: none"], [style*="visibility: hidden"]',
    );
    const size = this.dataset.zeroSize === "true" || hiddenByAncestor ? 0 : 10;
    return {
      x: 0,
      y: 0,
      width: size,
      height: size,
      top: 0,
      left: 0,
      right: size,
      bottom: size,
      toJSON: () => ({}),
    } as DOMRect;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("read page probe script", () => {
  it("returns the title and normalized body text", () => {
    document.title = "示例";
    document.body.innerHTML = "<main><h1>标题</h1>\n<p>多   个   空格</p></main>";

    const probe = runProbe();

    expect(probe.title).toBe("示例");
    expect(probe.text).toBe("标题 多 个 空格");
  });

  it("keeps only visible interactive elements in document order", () => {
    document.body.innerHTML = `
      <a href="/docs" aria-label="文档">文档</a>
      <button style="display: none">隐藏按钮</button>
      <div style="visibility: hidden"><button>隐藏父级</button></div>
      <a href="/zero" data-zero-size="true">零尺寸</a>
      <div role="button">自定义按钮</div>
      <input value="搜索词" />
      <span>不是可交互元素</span>
    `;

    const elements = runProbe().elements;

    expect(elements).toEqual([
      { tag: "a", label: "文档" },
      { tag: "div", role: "button", label: "自定义按钮" },
      { tag: "input", label: "搜索词" },
    ]);
  });

  it("skips fully transparent elements", () => {
    document.body.innerHTML = `
      <button style="opacity: 0">不可见</button>
      <button>可见</button>
    `;

    expect(runProbe().elements.map((element) => element.label)).toEqual(["可见"]);
  });

  it("returns empty results for a blank page", () => {
    expect(runProbe()).toEqual({ title: "", text: "", elements: [] });
  });
});
