/**
 * 下拉浮层的排版夹具：用真实 Chromium 验证「打开列表不移动页面、超长列表在浮层内滚动」。
 *
 * 与 shellLayout 一样只写关系型断言：视口高度来自配置，不写死像素结论。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Select, type SelectOption } from "../../src/components/controls/Select";

const MANY_OPTIONS: SelectOption<string>[] = Array.from({ length: 24 }, (_, index) => ({
  value: `option-${index}`,
  label: `选项 ${index}`,
}));

describe("select menu layout", () => {
  it("opens a long list without scrolling the container and scrolls inside the menu", () => {
    render(
      <div data-testid="scroll" style={{ height: 220, overflowY: "auto" }}>
        <div style={{ height: 120 }} />
        <Select ariaLabel="长列表" onChange={() => {}} options={MANY_OPTIONS} value="option-0" />
        <div style={{ height: 600 }} />
      </div>,
    );

    const scroll = screen.getByTestId("scroll");
    const scrollTopBefore = scroll.scrollTop;

    fireEvent.click(screen.getByRole("button", { name: "长列表" }));

    const listbox = screen.getByRole("listbox", { name: "长列表" });
    // 打开下拉不移动页面/面板；聚焦当前项不得把外层滚动容器带着走。
    expect(scroll.scrollTop).toBe(scrollTopBefore);
    // 菜单仍在控件内部，字号等继承不丢失。
    expect(scroll.contains(listbox)).toBe(true);
    // 超出上限的选项由菜单自己滚动，不再被面板裁掉。
    expect(listbox.scrollHeight).toBeGreaterThan(listbox.clientHeight);

    const rect = listbox.getBoundingClientRect();
    expect(rect.top).toBeGreaterThanOrEqual(0);
    expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight + 1);
  });

  it("opens upward when the trigger sits near the bottom edge", () => {
    render(
      <div style={{ paddingTop: 560 }}>
        <Select
          ariaLabel="贴底列表"
          onChange={() => {}}
          options={MANY_OPTIONS.slice(0, 4)}
          value="option-0"
        />
      </div>,
    );

    const trigger = screen.getByRole("button", { name: "贴底列表" });
    fireEvent.click(trigger);

    const listbox = screen.getByRole("listbox", { name: "贴底列表" });
    expect(listbox.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      trigger.getBoundingClientRect().top,
    );
  });
});
