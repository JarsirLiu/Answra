import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { GrepToolCall } from "../src/components/tool-call/renderers/grep";
import { expand, toolPart } from "./support/toolCallFixtures";

describe("Grep tool call renderer", () => {
  it("renders Grep content matches with line numbers", () => {
    render(
      <GrepToolCall
        part={toolPart(
          "Grep",
          { pattern: "useEffect", path: "src" },
          {
            type: "content",
            files: [
              {
                path: "src/a.ts",
                lines: [
                  { lineNumber: 3, text: "useEffect(() => {", kind: "match" },
                  { lineNumber: 4, text: "  return;", kind: "context" },
                ],
              },
            ],
            totalMatches: 1,
            shownMatches: 1,
            truncated: false,
            lineNumbers: true,
          },
        )}
      />,
    );

    expect(screen.getByText("useEffect")).toBeInTheDocument();
    expect(screen.queryByText("1 处匹配")).toBeNull();

    expand(/搜索/);
    expect(screen.getByText(/1 处匹配/)).toBeInTheDocument();
    expect(screen.getByText("src/a.ts")).toBeInTheDocument();
    expect(screen.getByText("useEffect(() => {")).toBeInTheDocument();
    expect(screen.getByText("return;")).toBeInTheDocument();
  });

  it("keeps model-facing Grep content in the shared panel", () => {
    const { container } = render(
      <GrepToolCall
        part={toolPart(
          "Grep",
          { pattern: "useEffect", output_mode: "content" },
          "src/a.ts:3:useEffect(() => {\nsrc/a.ts-4-  return;\n[结果达到上限]",
        )}
      />,
    );

    expect(screen.queryByText("匹配")).toBeNull();

    expand(/搜索/);
    expect(screen.getByText("匹配")).toBeInTheDocument();
    expect(screen.getByText("结果达到上限，已截断。")).toBeInTheDocument();
    expect(screen.queryByText("结果")).toBeNull();
    expect(container.querySelector("[data-tool-panel]")?.textContent).toContain(
      "src/a.ts:3:useEffect",
    );
    expect(container.querySelector("pre")).toHaveAttribute("data-wrap", "false");
  });

  it("labels model-facing Grep file results by their output mode", () => {
    render(
      <GrepToolCall part={toolPart("Grep", { pattern: "useEffect" }, "src/a.ts\nsrc/b.ts")} />,
    );

    expand(/搜索/);
    expect(screen.getByText("文件")).toBeInTheDocument();
    expect(screen.getByText("2 个文件")).toBeInTheDocument();
    expect(screen.queryByText("结果")).toBeNull();
  });
});
