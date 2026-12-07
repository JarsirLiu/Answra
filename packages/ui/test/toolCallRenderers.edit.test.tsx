import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EditToolCall } from "../src/components/tool-call/renderers/edit";
import { resolveToolCallRenderer } from "../src/components/tool-call/resolveToolCallRenderer";
import type { ToolCallPart } from "../src/components/tool-call/toolCallPart";
import { expand, toolPart } from "./support/toolCallFixtures";

describe("Edit tool call renderer", () => {
  it("maps the Edit tool name to its renderer", () => {
    expect(resolveToolCallRenderer("Edit")).toBe(EditToolCall);
  });

  it("summarizes an Edit replacement and expands to a diff", () => {
    render(
      <EditToolCall
        part={toolPart(
          "Edit",
          { file_path: "src/a.ts", old_string: "before", new_string: "after" },
          "The file src/a.ts has been updated successfully. Replaced 1 occurrence. No need to read it again to verify.",
        )}
      />,
    );

    expect(screen.getByRole("button", { name: /Edited a\.ts \+1 -1/ })).toBeInTheDocument();
    expect(screen.queryByText("before")).toBeNull();
    expect(screen.queryByText("after")).toBeNull();

    expand(/Edited a\.ts \+1 -1/);
    expect(screen.getByRole("button", { name: /Edited file/ })).toBeInTheDocument();
    expect(screen.getByText("a.ts")).toBeInTheDocument();
    expect(screen.getAllByText("+1")).toHaveLength(1);
    expect(screen.getAllByText("-1")).toHaveLength(1);
    expect(screen.getByText("before")).toBeInTheDocument();
    expect(screen.getByText("after")).toBeInTheDocument();
    expect(screen.queryByText("替换前")).toBeNull();
    expect(screen.queryByText("替换后")).toBeNull();
  });

  it("keeps the streamed Edit summary visible before the diff is available", async () => {
    const streaming: ToolCallPart = {
      id: "tool-1",
      kind: "tool",
      toolCallId: "tool-1",
      toolName: "Edit",
      state: "input-streaming",
      inputText: "x".repeat(1536),
    };
    const { rerender } = render(<EditToolCall part={streaming} />);

    expect(screen.getByText("准备中")).toBeInTheDocument();
    expect(screen.getByText("1.5 KB")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();

    rerender(
      <EditToolCall
        part={{
          ...streaming,
          state: "pending",
          input: { file_path: "src/a.ts", old_string: "before", new_string: "after" },
        }}
      />,
    );

    expect(screen.getByText("a.ts")).toBeInTheDocument();
    expect(screen.queryByText("1.5 KB")).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Edited a\.ts \+1 -1/ })).toBeInTheDocument(),
    );
  });

  it("labels an Edit with an empty old string as Created", () => {
    render(
      <EditToolCall
        part={toolPart(
          "Edit",
          { file_path: "src/new.ts", old_string: "", new_string: "one\ntwo" },
          "The file src/new.ts has been created successfully.",
        )}
      />,
    );

    expect(screen.getByRole("button", { name: /Created new\.ts \+2 -0/ })).toBeInTheDocument();

    expand(/Created new\.ts/);
    expect(screen.getByRole("button", { name: /Created file/ })).toBeInTheDocument();
    expect(screen.getByText("new.ts")).toBeInTheDocument();
    expect(screen.getByText("+2")).toBeInTheDocument();
    expect(screen.getByText("-0")).toBeInTheDocument();
  });

  it("shows a business failure returned as model content", () => {
    render(
      <EditToolCall
        part={toolPart(
          "Edit",
          { file_path: "src/a.ts", old_string: "missing", new_string: "after" },
          "工具调用失败（invalid-input）：旧内容未在文件中找到",
        )}
      />,
    );

    expect(screen.getByText("Edited")).toBeInTheDocument();
    expect(screen.queryByText(/旧内容未在文件中找到/)).toBeNull();

    expand(/Edited/);
    expect(screen.getByText("错误")).toBeInTheDocument();
    expect(screen.getByText(/旧内容未在文件中找到/)).toBeInTheDocument();
  });

  it("shows a hard Edit failure with the attempted replacement", () => {
    render(
      <EditToolCall
        part={toolPart(
          "Edit",
          { file_path: "src/a.ts", old_string: "before", new_string: "after" },
          undefined,
          "failed",
          "文件在读取后已被修改",
        )}
      />,
    );

    expect(screen.getByText("失败")).toBeInTheDocument();
    expect(screen.queryByText("文件在读取后已被修改")).toBeNull();

    expand(/Edited/);
    expect(screen.getByText("文件在读取后已被修改")).toBeInTheDocument();
    expect(screen.getByText("编辑未写入文件。")).toBeInTheDocument();
    expect(screen.getByText("before")).toBeInTheDocument();
    expect(screen.getByText("after")).toBeInTheDocument();
  });
});
