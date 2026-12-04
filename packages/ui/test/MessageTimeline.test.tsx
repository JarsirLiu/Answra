import type { ConversationMessagePart } from "@answra/shared";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { groupMessageParts, MessageTimeline } from "../src/components/chat/MessageTimeline";

const PARTS: ConversationMessagePart[] = [
  { id: "r1", kind: "reasoning", text: "先思考", state: "completed" },
  { id: "r2", kind: "reasoning", text: "再判断", state: "completed" },
  { id: "t1", kind: "text", text: "第一段", state: "completed" },
  { id: "t2", kind: "text", text: "第二段", state: "completed" },
  {
    id: "tool1",
    kind: "tool",
    toolCallId: "tool1",
    toolName: "Mystery",
    state: "completed",
    input: {},
    output: "done",
  },
  { id: "t3", kind: "text", text: "第三段", state: "streaming" },
];

const COMPLETED_WITH_PROCESS: ConversationMessagePart[] = [
  { id: "r1", kind: "reasoning", text: "先看看文件", state: "completed" },
  { id: "t1", kind: "text", text: "我先确认一下。", state: "completed" },
  {
    id: "tool1",
    kind: "tool",
    toolCallId: "tool1",
    toolName: "Read",
    state: "completed",
    input: { file_path: "a.ts" },
  },
  { id: "t2", kind: "text", text: "最终答案。", state: "completed" },
];

describe("MessageTimeline", () => {
  it("groups adjacent text and reasoning while preserving tool boundaries", () => {
    const segments = groupMessageParts(PARTS);

    expect(segments.map((segment) => segment.kind)).toEqual(["reasoning", "text", "tool", "text"]);
    expect(segments[0]).toMatchObject({ text: "先思考\n\n再判断" });
    expect(segments[1]).toMatchObject({ text: "第一段第二段" });
    expect(segments[3]).toMatchObject({ text: "第三段", streaming: true });
  });

  it("renders text, tool, and text in their real event order while streaming", () => {
    render(<MessageTimeline parts={PARTS} streaming thinking={false} />);

    const firstText = screen.getByText(/第一段/);
    const tool = screen.getByText("Mystery");
    const lastText = screen.getByText("第三段");

    expect(firstText.compareDocumentPosition(tool) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tool.compareDocumentPosition(lastText) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows the thinking state before a reasoning part exists", () => {
    render(<MessageTimeline parts={[]} thinking />);

    expect(screen.getByText("思考中…")).toBeInTheDocument();
  });

  it("folds reasoning, tools, and interim text behind a summary once complete", () => {
    render(<MessageTimeline parts={COMPLETED_WITH_PROCESS} thinking={false} />);

    expect(screen.getByText("最终答案。")).toBeInTheDocument();
    expect(screen.queryByText("我先确认一下。")).toBeNull();
    expect(screen.queryByText("a.ts")).toBeNull();
    expect(screen.getByText("工作过程")).toBeInTheDocument();

    const toggle = screen.getByRole("button", { name: /工作过程/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("我先确认一下。")).toBeInTheDocument();
    expect(screen.getByText("a.ts")).toBeInTheDocument();
  });

  it("keeps every step visible while the message is still streaming", () => {
    render(<MessageTimeline parts={COMPLETED_WITH_PROCESS} streaming thinking={false} />);

    expect(screen.getByText("我先确认一下。")).toBeInTheDocument();
    expect(screen.getByText("a.ts")).toBeInTheDocument();
    expect(screen.getByText("最终答案。")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /工作过程/ })).toBeNull();
  });

  it("does not fold a completed message that has no final text", () => {
    const parts = COMPLETED_WITH_PROCESS.filter((part) => part.kind !== "text");
    render(<MessageTimeline parts={parts} thinking={false} />);

    expect(screen.getByText("a.ts")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /工作过程/ })).toBeNull();
  });

  it("marks failed steps in the summary without auto-expanding", () => {
    const parts: ConversationMessagePart[] = [
      {
        id: "tool1",
        kind: "tool",
        toolCallId: "tool1",
        toolName: "Read",
        state: "failed",
        input: { file_path: "missing.ts" },
        errorText: "文件不存在",
      },
      { id: "t1", kind: "text", text: "读取失败了。", state: "completed" },
    ];
    render(<MessageTimeline parts={parts} thinking={false} />);

    expect(screen.getByText("1 步失败")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /工作过程/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.queryByText("missing.ts")).toBeNull();
  });

  it("does not fold a message that only reasoned", () => {
    const parts: ConversationMessagePart[] = [
      { id: "r1", kind: "reasoning", text: "先想想条件", state: "completed" },
      { id: "t1", kind: "text", text: "答案。", state: "completed" },
    ];
    render(<MessageTimeline parts={parts} thinking={false} />);

    expect(screen.queryByRole("button", { name: /工作过程/ })).toBeNull();
    expect(screen.getByText("答案。")).toBeInTheDocument();
  });

  it("counts interrupted steps without auto-expanding", () => {
    const parts: ConversationMessagePart[] = [
      {
        id: "tool1",
        kind: "tool",
        toolCallId: "tool1",
        toolName: "Read",
        state: "interrupted",
        input: { file_path: "a.ts" },
      },
      { id: "t1", kind: "text", text: "被打断了。", state: "completed" },
    ];
    render(<MessageTimeline parts={parts} thinking={false} />);

    expect(screen.getByText("1 步中断")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /工作过程/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("keeps reasoning collapsed when the work process is opened", () => {
    render(<MessageTimeline parts={COMPLETED_WITH_PROCESS} thinking={false} />);

    fireEvent.click(screen.getByRole("button", { name: /工作过程/ }));

    // 展开工作过程只还原过程顺序，思考内容仍由用户单独点开。
    expect(screen.queryByText("先看看文件")).toBeNull();
    const reasoning = screen.getByRole("button", { name: "切换思考过程" });
    expect(reasoning).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(reasoning);
    expect(screen.getByText("先看看文件")).toBeInTheDocument();
  });

  it("does not fold when the only text is whitespace", () => {
    const parts: ConversationMessagePart[] = [
      {
        id: "tool1",
        kind: "tool",
        toolCallId: "tool1",
        toolName: "Read",
        state: "completed",
        input: { file_path: "a.ts" },
      },
      { id: "t1", kind: "text", text: "   ", state: "completed" },
    ];
    render(<MessageTimeline parts={parts} thinking={false} />);

    expect(screen.queryByRole("button", { name: /工作过程/ })).toBeNull();
    expect(screen.getByText("a.ts")).toBeInTheDocument();
  });

  it("announces the summary counts in the toggle's accessible name", () => {
    render(<MessageTimeline parts={COMPLETED_WITH_PROCESS} thinking={false} />);

    expect(
      screen.getByRole("button", { name: "工作过程：1 步 · 读取 1，展开" }),
    ).toBeInTheDocument();
  });
});
