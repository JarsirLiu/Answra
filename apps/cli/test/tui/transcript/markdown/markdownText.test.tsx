import { Box } from "ink";
import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";
import { MarkdownColumnsContext } from "../../../../src/tui/transcript/markdown/columns";
import { MarkdownText } from "../../../../src/tui/transcript/markdown/MarkdownText";
import { countMarkdownLines } from "../../../../src/tui/transcript/virtualLayout";

/** 与 `ink-testing-library` 的 `stdout.columns` 一致，估算与渲染才可比。 */
const COLUMNS = 100;

function frameRows(frame: string): string[] {
  return frame.replace(/\n$/, "").split("\n");
}

function renderAtColumns(text: string) {
  return render(
    <MarkdownColumnsContext.Provider value={COLUMNS}>
      <Box flexDirection="column" width={COLUMNS}>
        <MarkdownText text={text} />
      </Box>
    </MarkdownColumnsContext.Provider>,
  );
}

describe("MarkdownText", () => {
  it("renders a GFM table as a bordered box", () => {
    const instance = render(
      <MarkdownText text={"| Name | Score |\n| --- | ---: |\n| Alice | 10 |"} />,
    );

    const frame = instance.lastFrame() ?? "";
    expect(frame).toContain("┌───────┬───────┐");
    expect(frame).toContain("│ Alice │    10 │");
    expect(frame).toContain("└───────┴───────┘");
    instance.unmount();
  });

  it("keeps fenced code out of table parsing", () => {
    const instance = render(<MarkdownText text={"```ts\na | b\n```"} />);

    const frame = instance.lastFrame() ?? "";
    expect(frame).toContain("ts");
    expect(frame).toContain("a | b");
    expect(frame).not.toContain("┌");
    instance.unmount();
  });
});

describe("MarkdownText blank lines", () => {
  it("drops the trailing newlines a model appends instead of drawing rows", () => {
    const noisy = render(<MarkdownText text={"收尾说明\n\n\n\n\n"} />);
    const plain = render(<MarkdownText text={"收尾说明"} />);

    expect(noisy.lastFrame()).toBe(plain.lastFrame());
    noisy.unmount();
    plain.unmount();
  });

  it("collapses repeated blank lines outside a fence to one", () => {
    const noisy = render(<MarkdownText text={"第一段\n\n\n\n第二段"} />);
    const plain = render(<MarkdownText text={"第一段\n\n第二段"} />);

    expect(noisy.lastFrame()).toBe(plain.lastFrame());
    noisy.unmount();
    plain.unmount();
  });

  it("treats CRLF line endings like LF", () => {
    const crlf = render(<MarkdownText text={"第一段\r\n\r\n第二段\r\n"} />);
    const lf = render(<MarkdownText text={"第一段\n\n第二段"} />);

    expect(crlf.lastFrame()).toBe(lf.lastFrame());
    crlf.unmount();
    lf.unmount();
  });

  it("keeps blank lines that belong to a fenced code block", () => {
    const instance = render(<MarkdownText text={"```\na\n\n\nb\n```"} />);
    const lines = frameRows(instance.lastFrame() ?? "");
    const a = lines.findIndex((line) => line.trim() === "a");
    const b = lines.findIndex((line) => line.trim() === "b");

    expect(a).toBeGreaterThanOrEqual(0);
    expect(b - a).toBe(3);
    instance.unmount();
  });

  it("renders exactly the rows the virtual layout estimates", () => {
    const samples = ["收尾说明\n\n\n\n\n", "第一段\n\n\n\n第二段", "```\na\n\n\nb\n```"];
    for (const text of samples) {
      const instance = renderAtColumns(text);

      expect(frameRows(instance.lastFrame() ?? "").length).toBe(
        countMarkdownLines(text, COLUMNS, COLUMNS),
      );
      instance.unmount();
    }
  });
});
