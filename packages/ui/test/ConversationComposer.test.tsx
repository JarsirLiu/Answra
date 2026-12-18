import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConversationComposer } from "../src/components/panels/ConversationComposer";
import type { ComposerState } from "../src/components/panels/composerAction";

function renderComposer(state: ComposerState, options: { value?: string } = {}) {
  const onSubmit = vi.fn();
  const onStop = vi.fn();
  const onValueChange = vi.fn();
  render(
    <ConversationComposer
      inputLabel="输入消息"
      onStop={onStop}
      onSubmit={onSubmit}
      onValueChange={onValueChange}
      placeholder="输入问题"
      state={state}
      value={options.value ?? ""}
    />,
  );
  return { onSubmit, onStop, onValueChange };
}

describe("ConversationComposer action buttons", () => {
  it("keeps unavailable input locked with a disabled non-busy submit", () => {
    renderComposer({ kind: "unavailable" });

    expect(screen.getByRole("textbox", { name: "输入消息" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "添加附件" })).toBeDisabled();
    const submit = screen.getByRole("button", { name: "发送消息" });
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute("aria-busy", "false");
    expect(screen.queryByRole("button", { name: "停止回复" })).not.toBeInTheDocument();
  });

  it("keeps a disabled submit while idle and empty, and enables it with content", () => {
    const { rerender } = render(
      <ConversationComposer
        inputLabel="输入消息"
        onSubmit={vi.fn()}
        placeholder="输入问题"
        state={{ kind: "idle", hasContent: false }}
        value=""
      />,
    );

    expect(screen.queryByRole("button", { name: "停止回复" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();

    rerender(
      <ConversationComposer
        inputLabel="输入消息"
        onSubmit={vi.fn()}
        placeholder="输入问题"
        state={{ kind: "idle", hasContent: true }}
        value="你好"
      />,
    );

    expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled();
  });

  it("shows only a primary stop while responding with an empty draft", () => {
    const { onStop } = renderComposer({ kind: "responding", hasContent: false });

    expect(screen.queryByRole("button", { name: "发送消息" })).not.toBeInTheDocument();
    const stop = screen.getByRole("button", { name: "停止回复" });
    expect(stop).toHaveClass("surface-control--primary");
    expect(stop).toHaveClass("surface-control--round");
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("hands the single button over to send while responding with a draft", () => {
    const { onSubmit, onStop } = renderComposer(
      { kind: "responding", hasContent: true },
      { value: "补充一句" },
    );

    // 单按钮切换：发送占位，停止按钮退场，但取消事实仍在，由 Esc 承接。
    expect(screen.queryByRole("button", { name: "停止回复" })).not.toBeInTheDocument();
    const send = screen.getByRole("button", { name: "发送消息" });
    expect(send).toBeEnabled();
    expect(send).toHaveClass("surface-control--primary");

    fireEvent.keyDown(screen.getByRole("textbox", { name: "输入消息" }), { key: "Escape" });
    expect(onStop).toHaveBeenCalledOnce();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(send);
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("stops with Escape while responding and leaves IME cancellation alone", () => {
    const { onStop } = renderComposer({ kind: "responding", hasContent: false });
    const input = screen.getByRole("textbox", { name: "输入消息" });

    fireEvent.keyDown(input, { key: "Escape" });
    expect(onStop).toHaveBeenCalledOnce();

    const composing = createEvent.keyDown(input, { key: "Escape" });
    Object.defineProperty(composing, "isComposing", { value: true });
    fireEvent(input, composing);
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("leaves Escape alone when there is nothing running", () => {
    const { onStop } = renderComposer({ kind: "idle", hasContent: true }, { value: "你好" });

    fireEvent.keyDown(screen.getByRole("textbox", { name: "输入消息" }), { key: "Escape" });
    expect(onStop).not.toHaveBeenCalled();
  });

  it("lets a cancellable chat submission be stopped while the editor stays editable", () => {
    const { onSubmit, onStop, onValueChange } = renderComposer({
      kind: "submitting",
      cancellable: true,
      hasContent: true,
    });

    const input = screen.getByRole("textbox", { name: "输入消息" });
    expect(input).toBeEnabled();
    expect(screen.queryByRole("button", { name: "发送消息" })).not.toBeInTheDocument();
    const stop = screen.getByRole("button", { name: "停止回复" });
    expect(stop).toHaveClass("surface-control--primary");

    fireEvent.change(input, { target: { value: "下一条" } });
    expect(onValueChange).toHaveBeenCalledWith("下一条");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("locks the editor and shows a busy submit while submission cannot be cancelled", () => {
    renderComposer({ kind: "submitting", cancellable: false, hasContent: true });

    expect(screen.getByRole("textbox", { name: "输入消息" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "添加附件" })).toBeDisabled();
    const submit = screen.getByRole("button", { name: "发送消息" });
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute("aria-busy", "true");
    expect(submit.querySelector(".conversation-composer-spinner")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "停止回复" })).not.toBeInTheDocument();
  });

  it("submits with Enter only when the send action is available", () => {
    const { onSubmit } = renderComposer({ kind: "idle", hasContent: true }, { value: "你好" });
    const input = screen.getByRole("textbox", { name: "输入消息" });

    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("blocks Enter while responding with an empty draft", () => {
    const { onSubmit } = renderComposer({ kind: "responding", hasContent: false });

    fireEvent.keyDown(screen.getByRole("textbox", { name: "输入消息" }), { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
