import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ReadToolCall } from "../src/components/tool-call/renderers/read";
import { expand, toolPart } from "./support/toolCallFixtures";

describe("Read tool call renderer", () => {
  it("summarizes a Read result without details or expandable content", () => {
    const { container } = render(
      <ReadToolCall
        part={toolPart(
          "Read",
          { file_path: "src/a.ts" },
          {
            type: "text",
            filePath: "src/a.ts",
            content: "one\ntwo",
            numLines: 2,
            startLine: 1,
            totalLines: 2,
            truncated: false,
          },
        )}
      />,
    );

    expect(screen.getByText("Read")).toBeInTheDocument();
    expect(screen.getByText("a.ts")).toBeInTheDocument();
    expect(screen.queryByText("2 行")).toBeNull();
    expect(screen.queryByText("one")).toBeNull();
    expect(container.querySelector("[aria-expanded]")).toBeNull();
    expect(container.querySelector("[data-tool-panel]")).toBeNull();
  });

  it("does not render the model-facing Read content", () => {
    const { container } = render(
      <ReadToolCall
        part={toolPart(
          "Read",
          { file_path: "src/a.ts" },
          "<system-reminder>文件内容约 100 tokens，仅显示第 1-2 行（共 9 行）。</system-reminder>\n\n1\tone\n2\ttwo",
        )}
      />,
    );

    expect(screen.queryByText(/system-reminder/)).toBeNull();
    expect(screen.queryByText("内容")).toBeNull();
    expect(screen.queryByText("结果")).toBeNull();
    expect(container.querySelector("pre")).toBeNull();
    expect(container.textContent).not.toContain("1\tone");
  });

  it("shows a Read failure with its reason when expanded", () => {
    render(
      <ReadToolCall
        part={toolPart(
          "Read",
          { file_path: "missing.opf" },
          undefined,
          "failed",
          "工具调用失败（invalid-input）：检测到二进制内容，无法按纯文本解码。",
        )}
      />,
    );

    expect(screen.getByText("失败")).toBeInTheDocument();
    expect(screen.queryByText(/检测到二进制内容/)).toBeNull();

    expand(/Read/);
    expect(screen.getByText("错误")).toBeInTheDocument();
    expect(screen.getByText("检测到二进制内容，无法按纯文本解码。")).toBeInTheDocument();
    expect(screen.queryByText(/工具调用失败/)).toBeNull();
  });
});
