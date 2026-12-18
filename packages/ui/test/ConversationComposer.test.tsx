import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConversationComposer } from "../src/components/panels/ConversationComposer";

function renderComposer(
  options: Partial<{
    value: string;
    streaming: boolean;
    submitDisabled: boolean;
  }> = {},
) {
  return render(
    <ConversationComposer
      inputLabel="输入消息"
      onStop={vi.fn()}
      onSubmit={vi.fn()}
      onValueChange={vi.fn()}
      placeholder="输入问题"
      streaming={options.streaming ?? false}
      submitDisabled={options.submitDisabled ?? false}
      value={options.value ?? ""}
    />,
  );
}

describe("ConversationComposer action buttons", () => {
  it("shows only stop while streaming with nothing to send", () => {
    renderComposer({ streaming: true, submitDisabled: true });

    expect(screen.getByRole("button", { name: "停止回复" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "发送消息" })).not.toBeInTheDocument();
  });

  it("shows stop and send once a follow-up can be sent during streaming", () => {
    renderComposer({ streaming: true, submitDisabled: false, value: "补充一句" });

    expect(screen.getByRole("button", { name: "停止回复" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled();
  });

  it("keeps the disabled send button while idle and empty", () => {
    renderComposer({ streaming: false, submitDisabled: true });

    expect(screen.queryByRole("button", { name: "停止回复" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();
  });
});
