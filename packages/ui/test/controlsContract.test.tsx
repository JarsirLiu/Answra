import { fireEvent, render, screen } from "@testing-library/react";
import { X } from "lucide-react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { IconButton } from "../src/components/controls/IconButton";
import { Select } from "../src/components/controls/Select";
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
});
