import { describe, expect, it } from "vitest";
import { createReadTextOutput, formatReadOutput } from "../../../src/core/tool/builtin/read/output";
import { TOOL_OUTPUT_MAX_BYTES } from "../../../src/core/tool/outputBound";

const BASE = { bytesRead: 10, filePath: "/tmp/a.txt", sizeBytes: 10 };

describe("Read output projection", () => {
  it("selects a 1-based line range and numbers lines from the start line", () => {
    const output = createReadTextOutput({ ...BASE, text: "a\nb\nc", offset: 2, limit: 1 });

    expect(output).toMatchObject({
      type: "text",
      content: "b",
      numLines: 1,
      startLine: 2,
      totalLines: 3,
      truncated: false,
    });
    expect(formatReadOutput(output)).toBe("2\tb");
  });

  it("clamps offsets and limits to at least one", () => {
    const output = createReadTextOutput({ ...BASE, text: "a\nb\nc", offset: 0, limit: 0 });

    expect(output).toMatchObject({ content: "a", startLine: 1, numLines: 1, totalLines: 3 });
  });

  it("normalizes CRLF line endings", () => {
    const output = createReadTextOutput({ ...BASE, text: "a\r\nb" });

    expect(output).toMatchObject({ content: "a\nb", numLines: 2, totalLines: 2 });
    expect(formatReadOutput(output)).toBe("1\ta\n2\tb");
  });

  it("reports empty files with an explicit reminder", () => {
    const output = createReadTextOutput({ ...BASE, text: "" });

    expect(output).toMatchObject({ content: "", numLines: 0, totalLines: 0 });
    expect(formatReadOutput(output)).toContain("内容为空");
  });

  it("reports offsets past the end of the file", () => {
    const output = createReadTextOutput({ ...BASE, text: "a\nb", offset: 9 });

    expect(output).toMatchObject({ content: "", numLines: 0, totalLines: 2, startLine: 9 });
    expect(formatReadOutput(output)).toContain("文件只有 2 行");
  });

  it("returns one byte-bounded page with a continuation hint for a long file", () => {
    const text = Array.from({ length: 5_000 }, () => "x".repeat(20)).join("\n");
    const output = createReadTextOutput({ ...BASE, text });

    expect(output).toMatchObject({ type: "text", truncated: true });
    expect(output.numLines).toBeLessThan(output.totalLines);
    expect(output.partialViewNotice).toContain("offset=");
    const formatted = formatReadOutput(output);
    expect(formatted).toContain("offset=");
    expect(Buffer.byteLength(formatted, "utf8")).toBeLessThanOrEqual(TOOL_OUTPUT_MAX_BYTES);
  });

  it("pages on a continuation offset without repeating or skipping lines", () => {
    const text = Array.from({ length: 3_000 }, (_, index) => `line-${index + 1}`).join("\n");
    const first = createReadTextOutput({ ...BASE, text });
    if (first.type !== "text") throw new Error("expected text output");
    const nextOffset = first.startLine + first.numLines;

    const second = createReadTextOutput({ ...BASE, text, offset: nextOffset, limit: 5 });

    expect(first.truncated).toBe(true);
    expect(second.startLine).toBe(nextOffset);
    expect(second.content.split("\n")[0]).toBe(`line-${nextOffset}`);
  });

  it("clips a single line that exceeds the page budget", () => {
    const output = createReadTextOutput({ ...BASE, text: "x".repeat(100_000) });

    expect(output).toMatchObject({ type: "text", truncated: true, numLines: 1 });
    expect(output.partialViewNotice).toContain("行本身超过单页上限");
    expect(Buffer.byteLength(formatReadOutput(output), "utf8")).toBeLessThanOrEqual(
      TOOL_OUTPUT_MAX_BYTES,
    );
  });

  it("clips a CJK line on a character boundary without replacement characters", () => {
    const output = createReadTextOutput({ ...BASE, text: "中".repeat(20_000) });
    const formatted = formatReadOutput(output);

    expect(output).toMatchObject({ type: "text", truncated: true, numLines: 1 });
    expect(formatted).not.toContain("\uFFFD");
    expect(formatted).toContain("中");
    expect(Buffer.byteLength(formatted, "utf8")).toBeLessThanOrEqual(TOOL_OUTPUT_MAX_BYTES);
  });

  it("keeps an explicit range that fits even when the file is longer", () => {
    const output = createReadTextOutput({ ...BASE, text: "a\nb\nc", offset: 1, limit: 1 });

    expect(output).toMatchObject({ content: "a", truncated: false });
    expect(output.partialViewNotice).toBeUndefined();
  });
});
