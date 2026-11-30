import { describe, expect, it } from "vitest";
import type { ToolContext } from "../../../src/core/tool";
import { createWebTools } from "../../../src/core/tool/builtin/web/tool";
import type { ToolHandlerFailure } from "../../../src/core/tool/contracts";

function context(): ToolContext {
  return {
    toolCallId: "web-quality-1",
    signal: new AbortController().signal,
    workspaceRoot: null,
    runId: "run-1",
    sessionId: "session-1",
  };
}

function htmlResponse(html: string): Response {
  return new Response(html, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

async function render(html: string, maxChars?: number): Promise<string> {
  const { webFetch } = createWebTools({
    fetch: (async () => htmlResponse(html)) as typeof fetch,
  });
  const result = await webFetch.handler(
    maxChars === undefined
      ? { url: "https://example.com/page" }
      : { url: "https://example.com/page", max_chars: maxChars },
    context(),
  );
  if ("text" in result) return result.text;
  throw new Error(
    `expected WebFetch output, got ${JSON.stringify(result satisfies ToolHandlerFailure)}`,
  );
}

describe("web fetch markdown rendering", () => {
  it("keeps headings, links, emphasis, code, lists, quotes and tables", async () => {
    const text = await render(`<html><body>
      <h2>Title</h2>
      <p>Intro with <a href="/docs">relative docs</a> and <a href="https://example.org/x?a=1&amp;b=2">external</a>.</p>
      <ul><li>one</li><li>two<ul><li>nested</li></ul></li></ul>
      <ol start="3"><li>third</li><li>fourth</li></ol>
      <blockquote><p>quoted</p></blockquote>
      <p>Inline <strong>bold</strong>, <em>italic</em>, <code>x = 1</code>.</p>
      <pre><code class="language-ts">const x = 1;
      </code></pre>
      <table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>
    </body></html>`);

    expect(text).toContain("## Title");
    expect(text).toContain("[relative docs](https://example.com/docs)");
    expect(text).toContain("[external](https://example.org/x?a=1&b=2)");
    expect(text).toContain("- one");
    expect(text).toContain("- two");
    expect(text).toContain("  - nested");
    expect(text).toContain("3. third");
    expect(text).toContain("4. fourth");
    expect(text).toContain("> quoted");
    expect(text).toContain("**bold**");
    expect(text).toContain("*italic*");
    expect(text).toContain("`x = 1`");
    expect(text).toContain("```ts");
    expect(text).toContain("const x = 1;");
    expect(text).toContain("| A | B |");
    expect(text).toContain("| 1 | 2 |");
  });

  it("drops hidden subtrees while keeping summary and visible text", async () => {
    const text = await render(
      "<div hidden>secret</div><span aria-hidden='true'>invisible</span>" +
        "<script>bad()</script><style>.x{color:red}</style><noscript>nos</noscript>" +
        "<details><summary>Summary</summary>collapsed body</details><p>visible</p>",
    );
    for (const hidden of ["secret", "invisible", "bad()", "color:red", "nos", "collapsed body"]) {
      expect(text).not.toContain(hidden);
    }
    expect(text).toContain("Summary");
    expect(text).toContain("visible");
  });

  it("keeps anchor text but does not emit unsafe link targets", async () => {
    const text = await render(
      '<p><a href="javascript:alert(1)">click</a> <a href="data:text/html,x">data</a></p>',
    );
    expect(text).toContain("click");
    expect(text).toContain("data");
    expect(text).not.toContain("javascript:");
    expect(text).not.toContain("data:text");
  });

  it("stays bounded on malformed markup", async () => {
    const text = await render(`<div><p>${"broken ".repeat(500)}</span></div>`);
    expect(text.length).toBeLessThan(10_000);
    expect(text).toContain("broken");
  });

  it("truncates at code point boundaries so surrogate pairs survive", async () => {
    const text = await render(`<p>😀😀😀😀😀😀</p>`, 5);
    expect(text).toBe("😀😀😀😀😀\n[内容已截断]");
  });

  it("keeps cell boundaries when a table cannot be rendered as Markdown", async () => {
    const spanned = await render(
      "<table><tr><th colspan='2'>Head</th></tr><tr><td>A</td><td>B</td></tr></table>",
    );
    expect(spanned).toContain("Head");
    expect(spanned).toContain("A | B");
    expect(spanned).not.toContain("HeadAB");

    const ragged = await render("<table><tr><th>A</th><th>B</th></tr><tr><td>1</td></tr></table>");
    expect(ragged).toContain("A | B");
    expect(ragged).not.toContain("| --- | --- |");
  });

  it("flattens block children in a link label to one line", async () => {
    const text = await render('<a href="/x"><div>line one</div><div>line two</div></a>');
    expect(text).toBe("[line one line two](https://example.com/x)");
    expect(text).not.toContain("\n");
  });

  it("emits repeated images only once", async () => {
    const text = await render(`<p>${"<img src='/i.png' alt='i'>".repeat(5)}</p>`);
    expect(text.match(/!\[i\]/gu)?.length).toBe(1);
  });

  it("stops rendering early so a huge page never builds an oversized body", async () => {
    const text = await render(`<p>${"x".repeat(100_000)}</p>`, 1000);
    expect(text.length).toBeLessThan(1100);
    expect(text).toContain("[内容已截断]");
  });

  it("resolves relative links against <base href>", async () => {
    const text = await render(
      '<html><head><base href="https://cdn.example.com/assets/"></head>' +
        '<body><a href="docs/guide">Guide</a><img src="logo.png" alt="logo"></body></html>',
    );
    expect(text).toContain("[Guide](https://cdn.example.com/assets/docs/guide)");
    expect(text).toContain("![logo](https://cdn.example.com/assets/logo.png)");
  });

  it("resolves a relative <base href> against the final URL", async () => {
    const text = await render(
      '<html><head><base href="/static/"></head><body><a href="x">x</a></body></html>',
    );
    expect(text).toContain("[x](https://example.com/static/x)");
  });

  it("ignores an unsafe <base href> and falls back to the page URL", async () => {
    const text = await render(
      '<html><head><base href="javascript:alert(1)"></head><body><a href="/x">x</a></body></html>',
    );
    expect(text).toContain("[x](https://example.com/x)");
  });
});
