import { describe, expect, it } from "vitest";
import { toBubbleMarkdown } from "../src/pet/speech";

describe("toBubbleMarkdown", () => {
  it("collapses whitespace and newlines into one line", () => {
    expect(toBubbleMarkdown("  第一行\n\n第二行\t结束  ")).toBe("第一行 第二行 结束");
  });

  it("replaces fenced code with a marker and keeps inline code as markdown", () => {
    expect(toBubbleMarkdown("先看这段：\n```ts\nconst a = 1;\n```\n再跑 `npm test`。")).toBe(
      "先看这段： [代码] 再跑 `npm test`。",
    );
  });

  it("also replaces an unclosed streaming fence with the marker", () => {
    expect(toBubbleMarkdown("先看\n```ts\nconst a = 1;")).toBe("先看 [代码]");
  });

  it("keeps inline markdown for rendering", () => {
    expect(toBubbleMarkdown("**完成**，运行 `npm test`，已~~删除~~")).toBe(
      "**完成**，运行 `npm test`，已~~删除~~",
    );
  });

  it("keeps link syntax and drops bare URLs outside links", () => {
    expect(
      toBubbleMarkdown("见 [文档](https://example.com/a?b=1)，或 https://example.com/x 直接看。"),
    ).toBe("见 [文档](https://example.com/a?b=1)，或 直接看。");
  });

  it("turns images into their alt text", () => {
    expect(toBubbleMarkdown("图示 ![架构图](https://example.com/a.png) 完成")).toBe(
      "图示 架构图 完成",
    );
  });

  it("flattens headings, lists, quotes and tables into one line", () => {
    expect(toBubbleMarkdown("## 标题\n- 第一项\n1. 第二项\n> 引用")).toBe(
      "**标题** • 第一项 1. 第二项 引用",
    );
    expect(toBubbleMarkdown("| 名称 | 值 |\n| --- | --- |\n| a | 1 |")).toBe("名称 · 值 a · 1");
  });

  it("returns an empty string when nothing is left", () => {
    expect(toBubbleMarkdown("```ts\nconst a = 1;\n```")).toBe("[代码]");
    expect(toBubbleMarkdown("   ")).toBe("");
  });
});
