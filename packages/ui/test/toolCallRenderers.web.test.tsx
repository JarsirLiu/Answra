import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WebFetchToolCall } from "../src/components/tool-call/renderers/webFetch";
import { WebSearchToolCall } from "../src/components/tool-call/renderers/webSearch";
import { resolveToolCallRenderer } from "../src/components/tool-call/resolveToolCallRenderer";
import { expand, toolPart } from "./support/toolCallFixtures";

describe("web tool call renderers", () => {
  it("maps the WebFetch tool name to its own renderer", () => {
    expect(resolveToolCallRenderer("WebFetch")).toBe(WebFetchToolCall);
  });

  it("renders WebFetch with URL, HTTP result, and body behind an expand", () => {
    const { container } = render(
      <WebFetchToolCall
        part={toolPart(
          "WebFetch",
          { url: "https://example.com/docs/page" },
          {
            url: "https://example.com/docs/page",
            text: "hello from page",
            bytes: 12_600,
            status: 200,
            statusText: "OK",
            responseTruncated: false,
            textTruncated: false,
            empty: false,
          },
        )}
      />,
    );

    expect(screen.getByText("https://example.com/docs/page")).toBeInTheDocument();
    expect(screen.getByText("Received 12.3KB (200 OK)")).toBeInTheDocument();
    expect(screen.queryByText("hello from page")).toBeNull();

    expand(/抓取网页/);
    expect(screen.getByText("hello from page")).toBeInTheDocument();
    expect(container.querySelectorAll("pre")).toHaveLength(1);
  });

  it("maps the WebSearch tool name to its search-box renderer", () => {
    expect(resolveToolCallRenderer("WebSearch")).toBe(WebSearchToolCall);
  });

  it("renders WebSearch as a query field with results behind an expand", () => {
    render(
      <WebSearchToolCall
        part={toolPart(
          "WebSearch",
          { query: "node.js" },
          [
            "搜索「node.js」（2 条）：",
            "1. [Node.js](https://nodejs.org/)",
            "  Node.js is a JavaScript runtime.",
            "2. [Docs](https://example.com/docs)",
            "  Read the docs.",
          ].join("\n"),
        )}
      />,
    );

    const header = screen.getByRole("button", { name: /搜索网页：node\.js/ });
    expect(screen.getByText("node.js")).toBeInTheDocument();
    expect(screen.getByText("2 条结果")).toBeInTheDocument();
    expect(screen.queryByText("Node.js is a JavaScript runtime.")).toBeNull();

    fireEvent.click(header);

    expect(screen.getByText("结果 · 2 条")).toBeInTheDocument();
    expect(screen.getByText("Node.js")).toBeInTheDocument();
    expect(screen.getByText("https://nodejs.org/")).toBeInTheDocument();
    expect(screen.getByText("Node.js is a JavaScript runtime.")).toBeInTheDocument();
    expect(screen.getByText("Read the docs.")).toBeInTheDocument();
  });

  it("reports an empty WebSearch result without inventing links", () => {
    const { container } = render(
      <WebSearchToolCall
        part={toolPart(
          "WebSearch",
          { query: "nothing" },
          "未找到与「nothing」相关的搜索结果，请换关键词重试。",
        )}
      />,
    );

    expect(screen.getByText("未找到")).toBeInTheDocument();
    expect(container.querySelector("[aria-expanded]")).toBeNull();
    expect(container.querySelectorAll("pre")).toHaveLength(0);
  });

  it("falls back to the raw WebSearch output when the text is not the shared format", () => {
    const { container } = render(
      <WebSearchToolCall part={toolPart("WebSearch", { query: "q" }, "unexpected payload")} />,
    );

    expand(/搜索网页/);
    expect(container.querySelector("pre")?.textContent).toBe("unexpected payload");
  });
});
