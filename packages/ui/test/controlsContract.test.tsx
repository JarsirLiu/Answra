import { fireEvent, render, screen } from "@testing-library/react";
import { X } from "lucide-react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ComboBox, type ComboBoxOptionsState } from "../src/components/controls/ComboBox";
import { IconButton } from "../src/components/controls/IconButton";
import { Menu, MenuItem, MenuRule } from "../src/components/controls/Menu";
import { Select, type SelectOption } from "../src/components/controls/Select";
import { SurfaceButton } from "../src/components/controls/SurfaceButton";

function SelectHarness() {
  const [value, setValue] = useState("low");
  return (
    <Select
      ariaLabel="档位"
      onChange={setValue}
      options={[
        { value: "low", label: "低" },
        { value: "medium", label: "中" },
        { value: "high", label: "高" },
      ]}
      value={value}
    />
  );
}

function ComboBoxHarness({
  options,
  optionsState = "ready",
  onRequestOptions,
}: {
  options: readonly string[];
  optionsState?: ComboBoxOptionsState;
  onRequestOptions?: () => void;
}) {
  const [value, setValue] = useState("");
  return (
    <ComboBox
      ariaLabel="模型 ID"
      onChange={setValue}
      onRequestOptions={onRequestOptions}
      options={options}
      optionsState={optionsState}
      value={value}
    />
  );
}

function MenuHarness() {
  const [mode, setMode] = useState("b");
  return (
    <>
      <Menu ariaLabel="工作模式" initialFocus="selected">
        {[
          { id: "a", label: "甲" },
          { id: "b", label: "乙" },
          { id: "c", label: "丙" },
        ].map((item) => (
          <MenuItem checked={mode === item.id} key={item.id} onSelect={() => setMode(item.id)}>
            {item.label}
          </MenuItem>
        ))}
        <MenuRule />
      </Menu>
      <output data-testid="mode">{mode}</output>
    </>
  );
}

describe("control primitives", () => {
  it("keeps SurfaceButton on the md proportion by default", () => {
    render(<SurfaceButton>确认</SurfaceButton>);

    const button = screen.getByRole("button", { name: "确认" });
    expect(button).toHaveClass("surface-control");
    expect(button).toHaveClass("surface-control--md");
    expect(button).not.toHaveClass("surface-control--icon");
  });

  it("lets SurfaceButton pick a proportion without changing its variant", () => {
    render(
      <SurfaceButton size="sm" variant="primary">
        保存
      </SurfaceButton>,
    );

    const button = screen.getByRole("button", { name: "保存" });
    expect(button).toHaveClass("surface-control--primary");
    expect(button).toHaveClass("surface-control--sm");
  });

  it("renders IconButton as a labelled square with no text content", () => {
    render(<IconButton icon={X} label="关闭" />);

    const button = screen.getByRole("button", { name: "关闭" });
    expect(button).toHaveAttribute("aria-label", "关闭");
    expect(button).toHaveClass("surface-control--icon");
    expect(button).toHaveClass("surface-control--md");
    expect(button).toHaveTextContent("");
    expect(button.querySelector("svg")).toHaveAttribute("width", "14");
  });

  it("scales the IconButton glyph with its size token", () => {
    render(<IconButton icon={X} label="移除截图" size="xs" />);

    const button = screen.getByRole("button", { name: "移除截图" });
    expect(button).toHaveClass("surface-control--xs");
    expect(button.querySelector("svg")).toHaveAttribute("width", "12");
  });

  it("opts icon actions into the round shape tier without changing size or variant", () => {
    render(<IconButton icon={X} label="停止回复" round />);

    const button = screen.getByRole("button", { name: "停止回复" });
    expect(button).toHaveClass("surface-control--round");
    expect(button).toHaveClass("surface-control--icon");
    expect(button).toHaveClass("surface-control--md");
  });

  it("keeps the outline variant on the same proportion as other variants", () => {
    render(
      <SurfaceButton size="sm" variant="outline">
        停止
      </SurfaceButton>,
    );

    const button = screen.getByRole("button", { name: "停止" });
    expect(button).toHaveClass("surface-control--outline");
    expect(button).toHaveClass("surface-control--sm");
  });

  it("opens a product listbox and commits the picked option", () => {
    render(<SelectHarness />);
    const trigger = screen.getByRole("button", { name: "档位" });
    expect(trigger).toHaveTextContent("低");

    fireEvent.click(trigger);
    expect(screen.getByRole("listbox", { name: "档位" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("option", { name: "中" }));
    expect(trigger).toHaveTextContent("中");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("moves the active option with the keyboard and commits with Enter", () => {
    render(<SelectHarness />);
    const trigger = screen.getByRole("button", { name: "档位" });

    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const active = screen.getByRole("option", { name: "低" });
    expect(active).toHaveFocus();

    fireEvent.keyDown(active, { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByRole("option", { name: "中" }), { key: "Enter" });

    expect(trigger).toHaveTextContent("中");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("closes on Escape and returns focus to the trigger", () => {
    render(<SelectHarness />);
    const trigger = screen.getByRole("button", { name: "档位" });
    trigger.focus();

    fireEvent.click(trigger);
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("option", { name: "低" }), { key: "Escape" });

    expect(screen.queryByRole("listbox")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("closes when a pointer goes down outside the control", () => {
    render(<SelectHarness />);
    fireEvent.click(screen.getByRole("button", { name: "档位" }));
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("closes on Tab without committing the active option", () => {
    render(<SelectHarness />);
    const trigger = screen.getByRole("button", { name: "档位" });

    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByRole("option", { name: "低" }), { key: "Tab" });

    expect(screen.queryByRole("listbox")).toBeNull();
    expect(trigger).toHaveTextContent("低");
  });

  it("caps a long listbox and scrolls it inside the control", () => {
    const options: SelectOption<string>[] = Array.from({ length: 20 }, (_, index) => ({
      value: `option-${index}`,
      label: `选项 ${index}`,
    }));
    render(<Select ariaLabel="长列表" onChange={() => {}} options={options} value="option-0" />);

    const trigger = screen.getByRole("button", { name: "长列表" });
    fireEvent.click(trigger);

    const listbox = screen.getByRole("listbox", { name: "长列表" });
    // 菜单留在控件内部：选项沿用表单字号，不因为脱离 DOM 上下文而变大。
    expect(trigger.closest(".select")?.contains(listbox)).toBe(true);
    expect(listbox).toHaveStyle({ maxHeight: "160px" });
    expect(screen.getAllByRole("option")).toHaveLength(20);
  });

  it("opens upward when there is not enough room below the trigger", () => {
    render(<SelectHarness />);
    const trigger = screen.getByRole("button", { name: "档位" });
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
      bottom: 730,
      height: 30,
      left: 10,
      right: 210,
      top: 700,
      width: 200,
      x: 10,
      y: 700,
      toJSON: () => ({}),
    } as DOMRect);

    fireEvent.click(trigger);

    const listbox = screen.getByRole("listbox", { name: "档位" });
    expect(listbox).toHaveClass("is-up");
    expect(listbox).toHaveStyle({ maxHeight: "160px" });
  });

  it("keeps a free-typed value and commits a pick from the candidate list", () => {
    const onRequestOptions = vi.fn();
    render(
      <ComboBoxHarness onRequestOptions={onRequestOptions} options={["gpt-4o", "gpt-4o-mini"]} />,
    );

    const input = screen.getByRole("combobox", { name: "模型 ID" });
    fireEvent.change(input, { target: { value: "hand-written" } });
    expect(input).toHaveValue("hand-written");

    fireEvent.click(screen.getByRole("button", { name: "选择模型 ID" }));
    // 展开才读取候选：手写不会触发网络请求。
    expect(onRequestOptions).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("option", { name: "gpt-4o-mini" }));

    expect(input).toHaveValue("gpt-4o-mini");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("explains an empty candidate list instead of opening a blank popup", () => {
    render(<ComboBoxHarness options={[]} />);

    fireEvent.click(screen.getByRole("button", { name: "选择模型 ID" }));
    expect(screen.getByRole("status")).toHaveTextContent("端点没有返回模型。");
  });

  it("moves the active candidate with arrow keys without leaving the input", () => {
    render(<ComboBoxHarness options={["a-model", "b-model"]} />);
    const input = screen.getByRole("combobox", { name: "模型 ID" });

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("listbox", { name: "模型 ID" })).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(input).toHaveValue("b-model");
    expect(input).toHaveFocus();
  });

  it("opens a menu on the selected item and wraps with arrow keys", () => {
    render(<MenuHarness />);

    const selected = screen.getByRole("menuitemradio", { name: "乙" });
    expect(selected).toHaveAttribute("aria-checked", "true");
    expect(selected).toHaveFocus();

    fireEvent.keyDown(selected, { key: "ArrowDown" });
    expect(screen.getByRole("menuitemradio", { name: "丙" })).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("menuitemradio", { name: "丙" }), { key: "ArrowDown" });
    expect(screen.getByRole("menuitemradio", { name: "甲" })).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("menuitemradio", { name: "甲" }), { key: "ArrowUp" });
    expect(screen.getByRole("menuitemradio", { name: "丙" })).toHaveFocus();
  });

  it("moves to the first and last menu item with Home and End", () => {
    render(<MenuHarness />);

    fireEvent.keyDown(screen.getByRole("menuitemradio", { name: "乙" }), { key: "End" });
    expect(screen.getByRole("menuitemradio", { name: "丙" })).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("menuitemradio", { name: "丙" }), { key: "Home" });
    expect(screen.getByRole("menuitemradio", { name: "甲" })).toHaveFocus();
  });

  it("commits the picked menu item and marks it checked", () => {
    render(<MenuHarness />);

    fireEvent.click(screen.getByRole("menuitemradio", { name: "丙" }));

    expect(screen.getByTestId("mode")).toHaveTextContent("c");
    expect(screen.getByRole("menuitemradio", { name: "丙" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("separator")).toBeInTheDocument();
  });
});
