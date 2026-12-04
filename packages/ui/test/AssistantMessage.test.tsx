import type { ConversationMessagePart } from "@answra/shared";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AssistantMessage } from "../src/components/chat/AssistantMessage";

const PARTS: ConversationMessagePart[] = [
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

describe("AssistantMessage", () => {
  it("copies only the final response once the process is folded", async () => {
    const onCopy = vi.fn();
    render(<AssistantMessage onCopy={onCopy} parts={PARTS} />);

    expect(screen.getByText("最终答案。")).toBeInTheDocument();
    expect(screen.queryByText("我先确认一下。")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "复制" }));

    await waitFor(() => expect(onCopy).toHaveBeenCalledWith("最终答案。"));
  });
});
