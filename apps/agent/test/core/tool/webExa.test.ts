import { describe, expect, it } from "vitest";
import type { ToolContext } from "../../../src/core/tool";
import { SEARCH_PROVIDERS } from "../../../src/core/tool/builtin/web/searchProviders";
import { createWebTools } from "../../../src/core/tool/builtin/web/tool";

function context(): ToolContext {
  return {
    toolCallId: "web-exa-1",
    signal: new AbortController().signal,
    workspaceRoot: null,
    runId: "run-1",
    sessionId: "session-1",
  };
}

function fakeFetch(
  handler: (url: URL, init?: RequestInit) => Response | Promise<Response>,
): typeof fetch {
  return (async (input, init) => {
    const raw =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return handler(new URL(raw), init);
  }) as typeof fetch;
}

function sse(text: string): Response {
  const payload = { result: { content: [{ type: "text", text }] } };
  return new Response(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function directJson(text: string): Response {
  return new Response(JSON.stringify({ result: { content: [{ type: "text", text }] } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function block(title: string, url: string, highlights: string, published?: string): string {
  return [
    `Title: ${title}`,
    `URL: ${url}`,
    `Published: ${published ?? "N/A"}`,
    "Author: N/A",
    `Highlights:\n${highlights}`,
  ].join("\n");
}

function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

describe("web search via keyless Exa MCP", () => {
  it("returns structured hits with published time from an SSE response", async () => {
    const { webSearch } = createWebTools({
      fetch: fakeFetch((url) => {
        if (url.hostname === "mcp.exa.ai") {
          return sse(
            [
              block(
                "顺丰 大模型应用开发工程师",
                "https://hr.sf-express.com/job/1",
                "职责：负责多智能体系统设计与开发。",
                "2026-11-25",
              ),
              block(
                "荔枝 大模型应用工程师",
                "https://jobs.lizhiinc.com/job/2",
                "负责 AI Agent 开发与 RAG 优化。",
              ),
            ].join("\n\n---\n\n"),
          );
        }
        return html("<html></html>");
      }),
    });

    const result = await webSearch.handler({ query: "大模型应用开发 招聘", limit: 2 }, context());

    expect(typeof result).toBe("string");
    expect(result).toContain("搜索「大模型应用开发 招聘」（2 条）");
    expect(result).toContain("1. [顺丰 大模型应用开发工程师](https://hr.sf-express.com/job/1)");
    expect(result).toContain("发布时间：2026-11-25");
    expect(result).toContain("负责多智能体系统设计与开发");
    expect(result).not.toContain("未找到");
  });

  it("accepts a direct JSON MCP response without an SSE envelope", async () => {
    const { webSearch } = createWebTools({
      fetch: fakeFetch((url) =>
        url.hostname === "mcp.exa.ai"
          ? directJson(block("岗位 A", "https://example.com/a", "摘要 A"))
          : html("<html></html>"),
      ),
    });

    const result = await webSearch.handler({ query: "岗位 A" }, context());

    expect(result).toContain("[岗位 A](https://example.com/a)");
    expect(result).not.toContain("发布时间：N/A");
  });

  it("caps each Exa snippet to keep the model context bounded", async () => {
    const long = "岗位职责".repeat(1_500);
    const { webSearch } = createWebTools({
      fetch: fakeFetch((url) =>
        url.hostname === "mcp.exa.ai"
          ? sse(block("长岗位", "https://example.com/long", long))
          : html("<html></html>"),
      ),
    });

    const result = await webSearch.handler({ query: "长岗位" }, context());

    expect(result).toContain("[摘要已截断]");
    expect(typeof result === "string" && result.length).toBeLessThan(2_000);
  });

  it("reports a failure when the only provider is rate limited", async () => {
    const { webSearch } = createWebTools({
      fetch: fakeFetch(() => html("rate limited", 429)),
      searchProviders: SEARCH_PROVIDERS.slice(0, 1),
    });

    const result = await webSearch.handler({ query: "AI Agent 招聘" }, context());

    expect(result).toMatchObject({ ok: false, code: "handler-failed" });
  });

  it("reports a failure on an MCP error payload", async () => {
    const { webSearch } = createWebTools({
      fetch: fakeFetch(
        () =>
          new Response(JSON.stringify({ error: { message: "quota exceeded" } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
      searchProviders: SEARCH_PROVIDERS.slice(0, 1),
    });

    const result = await webSearch.handler({ query: "AI Agent 招聘" }, context());

    expect(result).toMatchObject({ ok: false, code: "handler-failed" });
  });

  it("reports a failure when the provider returns no usable blocks", async () => {
    const { webSearch } = createWebTools({
      fetch: fakeFetch(() => sse("")),
      searchProviders: SEARCH_PROVIDERS.slice(0, 1),
    });

    const result = await webSearch.handler({ query: "AI Agent 招聘" }, context());

    expect(result).toMatchObject({ ok: false, code: "handler-failed" });
  });

  it("reports all providers unavailable as a failure, not as bad keywords", async () => {
    const { webSearch } = createWebTools({
      fetch: fakeFetch(() => html("")),
      searchProviders: [],
    });

    const result = await webSearch.handler({ query: "大模型应用开发 招聘" }, context());

    expect(result).toMatchObject({ ok: false, code: "handler-failed" });
    expect(
      typeof result === "object" && result !== null && "message" in result ? result.message : "",
    ).toContain("所有搜索服务均不可用");
  });

  it("keeps the current year in the tool description", () => {
    const { webSearch } = createWebTools();
    expect(webSearch.metadata.description).toContain(String(new Date().getFullYear()));
  });
});
