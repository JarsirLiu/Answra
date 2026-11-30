import { describe, expect, it } from "vitest";
import type { ToolContext } from "../../../src/core/tool";
import { createWebTools } from "../../../src/core/tool/builtin/web/tool";

function context(): ToolContext {
  return {
    toolCallId: "web-providers-1",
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

function mcpResult(text?: string, structured?: unknown): Response {
  const result: Record<string, unknown> = { content: [{ type: "text", text: text ?? "" }] };
  if (structured !== undefined) result.structuredContent = structured;
  return new Response(`data: ${JSON.stringify({ result })}\n\n`, { status: 200 });
}

const failed = () =>
  new Response("<html></html>", {
    status: 200,
    headers: { "content-type": "text/html" },
  });

describe("keyless search provider failover", () => {
  it("reads Parallel results from structuredContent", async () => {
    const { webSearch } = createWebTools({
      fetch: fakeFetch((url) => {
        if (url.hostname === "mcp.exa.ai") return failed();
        if (url.hostname === "search.parallel.ai") {
          return mcpResult(undefined, {
            results: [
              {
                url: "https://careers.tencent.com/job/1",
                title: "腾讯 AI 应用工程师",
                publish_date: "2026-11-20",
                excerpts: ["负责 Agent 架构", "负责 RAG 优化"],
              },
            ],
          });
        }
        return failed();
      }),
    });

    const result = await webSearch.handler({ query: "AI 应用工程师 招聘" }, context());

    expect(result).toContain("[腾讯 AI 应用工程师](https://careers.tencent.com/job/1)");
    expect(result).toContain("发布时间：2026-11-20");
    expect(result).toContain("负责 Agent 架构");
  });

  it("reads Firecrawl results from a JSON text payload", async () => {
    const { webSearch } = createWebTools({
      fetch: fakeFetch((url) => {
        if (url.hostname === "mcp.firecrawl.dev") {
          return mcpResult(
            JSON.stringify({
              success: true,
              data: {
                web: [
                  {
                    url: "https://careers.tencent.com/job/2",
                    title: "混元大模型应用算法工程师",
                    description: "机器学习相关背景",
                  },
                ],
              },
            }),
          );
        }
        return failed();
      }),
    });

    const result = await webSearch.handler({ query: "大模型应用 招聘" }, context());

    expect(result).toContain("[混元大模型应用算法工程师](https://careers.tencent.com/job/2)");
    expect(result).toContain("机器学习相关背景");
  });

  it("sends TinyFish keyless mode and reads its results", async () => {
    const seen: RequestInit[] = [];
    const { webSearch } = createWebTools({
      fetch: fakeFetch((url, init) => {
        if (url.hostname === "agent.tinyfish.ai") {
          seen.push(init ?? {});
          return mcpResult(
            JSON.stringify({
              results: [
                {
                  url: "https://liepin.com/a/1.shtml",
                  title: "大模型应用开发招聘",
                  snippet: "集团 AI 平台推动大模型应用落地",
                },
              ],
            }),
          );
        }
        return failed();
      }),
    });

    const result = await webSearch.handler({ query: "大模型应用开发 招聘" }, context());

    const headers = seen[0]?.headers as Record<string, string> | undefined;
    expect(headers?.["X-TinyFish-Access-Mode"]).toBe("keyless");
    expect(result).toContain("[大模型应用开发招聘](https://liepin.com/a/1.shtml)");
    expect(result).toContain("集团 AI 平台推动大模型应用落地");
  });

  it("uses Tavily keyless access mode and reads plain JSON", async () => {
    const seen: RequestInit[] = [];
    const { webSearch } = createWebTools({
      fetch: fakeFetch((url, init) => {
        if (url.hostname === "api.tavily.com") {
          seen.push(init ?? {});
          return new Response(
            JSON.stringify({
              results: [
                {
                  url: "https://m.liepin.com/job/1.shtml",
                  title: "北京大模型应用开发招聘",
                  content: "参与法律领域大模型应用开发",
                },
              ],
            }),
            { status: 200 },
          );
        }
        return failed();
      }),
    });

    const result = await webSearch.handler({ query: "大模型应用开发 招聘" }, context());

    const headers = seen[0]?.headers as Record<string, string> | undefined;
    expect(headers?.["X-Tavily-Access-Mode"]).toBe("keyless");
    expect(result).toContain("[北京大模型应用开发招聘](https://m.liepin.com/job/1.shtml)");
    expect(result).toContain("参与法律领域大模型应用开发");
  });

  it("falls through a hung provider to the next one instead of timing out the whole tool", async () => {
    const seen: string[] = [];
    const { webSearch } = createWebTools({
      searchProviderTimeoutMs: 60,
      fetch: fakeFetch((url, init) => {
        if (url.hostname === "mcp.exa.ai") {
          seen.push("exa");
          // 模拟“连上但不响应”：只在信号中止时结束，和真实 fetch 的 abort 行为一致。
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(new DOMException("aborted", "AbortError"));
            });
          });
        }
        if (url.hostname === "search.parallel.ai") {
          seen.push("parallel");
          return mcpResult(undefined, {
            results: [
              {
                url: "https://careers.tencent.com/job/backup",
                title: "备用岗位",
                publish_date: "2026-11-30",
                excerpts: ["由 Parallel 返回"],
              },
            ],
          });
        }
        return failed();
      }),
    });

    const result = await webSearch.handler({ query: "AI 应用工程师 招聘" }, context());

    expect(seen).toEqual(["exa", "parallel"]);
    expect(result).toContain("[备用岗位](https://careers.tencent.com/job/backup)");
  });

  it("fails explicitly after all keyless providers fail and never requests Bing", async () => {
    const seen: URL[] = [];
    const { webSearch } = createWebTools({
      fetch: fakeFetch((url) => {
        seen.push(url);
        return failed();
      }),
    });

    const result = await webSearch.handler({ query: "AI Agent 招聘" }, context());

    expect(result).toMatchObject({ ok: false, code: "handler-failed" });
    expect(seen.some((url) => url.hostname.includes("bing"))).toBe(false);
  });
});
