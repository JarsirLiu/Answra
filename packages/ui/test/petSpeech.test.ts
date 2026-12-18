import { describe, expect, it } from "vitest";
import { PET_BUBBLE_MAX_CHARS, toBubbleText } from "../src/pet/speech";

describe("toBubbleText", () => {
  it("collapses whitespace and trims the text", () => {
    expect(toBubbleText("  第一行\n\n第二行\t结束  ")).toBe("第一行 第二行 结束");
  });

  it("replaces fenced code with a marker and drops inline code syntax", () => {
    expect(toBubbleText("先看这段：\n```ts\nconst a = 1;\n```\n再跑 `npm test`。")).toBe(
      "先看这段： [代码] 再跑 。",
    );
  });

  it("keeps link text and drops bare URLs", () => {
    expect(
      toBubbleText("见 [文档](https://example.com/a?b=1)，或 https://example.com/x 直接看。"),
    ).toBe("见 文档，或 直接看。");
  });

  it("keeps the latest characters without splitting surrogate pairs", () => {
    const text = "😀".repeat(10) + "字".repeat(10);
    const result = toBubbleText(text, 12);
    expect([...result]).toHaveLength(13);
    expect(result.startsWith("…")).toBe(true);
    expect(result.endsWith("字".repeat(10))).toBe(true);
  });

  it("keeps the end of a long reply instead of its opening", () => {
    const result = toBubbleText(`${"开头".repeat(100)}最新回复`, 20);
    expect(result.startsWith("…")).toBe(true);
    expect(result).toContain("最新回复");
  });

  it("returns an empty string when nothing is left", () => {
    expect(toBubbleText("```ts\nconst a = 1;\n```")).toBe("[代码]");
    expect(toBubbleText("   ")).toBe("");
  });

  it("drops the text but keeps the marker when the budget is zero", () => {
    expect(toBubbleText("abc", 0)).toBe("…");
    expect(toBubbleText("", 0)).toBe("");
  });

  it("uses the one-line default budget and marks the omitted opening", () => {
    const result = toBubbleText("字".repeat(200));
    expect(PET_BUBBLE_MAX_CHARS).toBeLessThanOrEqual(20);
    expect([...result]).toHaveLength(PET_BUBBLE_MAX_CHARS + 1);
    expect(result.startsWith("…")).toBe(true);
  });
});
