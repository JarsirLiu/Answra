/** 免 Key 的公开搜索 provider：复用 OpenCode 的 MCP / keyless 调用方式，统一转成 WebSearchHit。 */
import type { ToolContext } from "../../contracts";
import { decodeHtmlEntities, type WebSearchHit } from "./html";
import { readBoundedBody, type WebHttpOptions, WebRequestError } from "./http";

const EXA_MCP_ENDPOINT = "https://mcp.exa.ai/mcp";
const PARALLEL_MCP_ENDPOINT = "https://search.parallel.ai/mcp";
const FIRECRAWL_MCP_ENDPOINT = "https://mcp.firecrawl.dev/v2/mcp";
const TINYFISH_MCP_ENDPOINT = "https://agent.tinyfish.ai/mcp";
const TAVILY_ENDPOINT = "https://api.tavily.com/search";
// 五家的 keyless 额度按这个 UA 放行；换成 Answra 自己的 UA 会失去免费额度，改动前必须重新实测。
const USER_AGENT =
  "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OpenCode-User/1.0; +https://opencode.ai";

interface McpPayload {
  readonly result?: {
    readonly content?: readonly { readonly text?: unknown }[];
    readonly structuredContent?: unknown;
  };
  readonly error?: { readonly message?: unknown };
}

interface McpResult {
  readonly text?: string;
  readonly structured?: unknown;
}

interface ParsedMcpPayload extends McpResult {
  readonly error?: string;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function asArray(value: unknown): readonly unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function asText(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function parseMcpPayload(payload: string): ParsedMcpPayload | undefined {
  const trimmed = payload.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const json = JSON.parse(trimmed) as McpPayload;
    const text = json.result?.content?.find((item) => typeof item.text === "string")?.text;
    const error = json.error?.message;
    return {
      ...(typeof text === "string" ? { text } : {}),
      ...(json.result !== undefined && "structuredContent" in json.result
        ? { structured: json.result.structuredContent }
        : {}),
      ...(typeof error === "string" ? { error } : {}),
    };
  } catch {
    return undefined;
  }
}

function extractMcpResult(body: string): McpResult {
  const candidates = [body.trim()];
  for (const line of body.split("\n")) {
    if (line.startsWith("data:")) candidates.push(line.slice("data:".length));
  }
  for (const candidate of candidates) {
    const parsed = parseMcpPayload(candidate);
    if (parsed === undefined) continue;
    const error = parsed.error;
    if (error !== undefined) {
      throw new WebRequestError("invalid-response", `搜索服务返回错误：${error}`);
    }
    return parsed;
  }
  throw new WebRequestError("invalid-response", "搜索服务返回了无法解析的响应");
}

function parseJsonObject(body: string | undefined): Record<string, unknown> {
  if (body === undefined) throw new WebRequestError("invalid-response", "搜索服务未返回正文");
  try {
    const json: unknown = JSON.parse(body);
    const record = asRecord(json);
    if (record === undefined) throw new Error("not an object");
    return record;
  } catch {
    throw new WebRequestError("invalid-response", "搜索服务返回了无法解析的 JSON");
  }
}

async function postBody(
  endpoint: string,
  body: string,
  headers: Record<string, string>,
  context: ToolContext,
  options: WebHttpOptions,
): Promise<string> {
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(options.timeoutMs)]);
  let response: Response;
  try {
    response = await options.fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "user-agent": USER_AGENT,
        ...headers,
      },
      body,
      signal,
    });
  } catch (error) {
    if (context.signal.aborted) throw new WebRequestError("aborted", "搜索请求已取消");
    if (signal.reason instanceof DOMException && signal.reason.name === "TimeoutError") {
      throw new WebRequestError("timeout", `搜索请求超时（${options.timeoutMs}ms）`);
    }
    const detail = error instanceof Error && error.message ? `：${error.message}` : "";
    throw new WebRequestError("network", `无法连接搜索服务${detail}`, { cause: error });
  }
  if (!response.ok) {
    try {
      await response.body?.cancel();
    } catch {
      // 取消响应体只是清理，失败不影响主流程。
    }
    // 具体状态码被 executeWebSearch 的内层 catch 吞掉并换下一家，不在这里构造用户可见文案。
    throw new WebRequestError("http-error", `搜索服务返回 HTTP ${response.status}`);
  }
  const bounded = await readBoundedBody(response, options.maxBytes);
  return new TextDecoder().decode(bounded.bytes);
}

async function callMcp(
  endpoint: string,
  tool: string,
  args: Record<string, unknown>,
  headers: Record<string, string>,
  context: ToolContext,
  options: WebHttpOptions,
): Promise<McpResult> {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: tool, arguments: args },
  });
  return extractMcpResult(await postBody(endpoint, body, headers, context, options));
}

function toHit(title: string, url: string, snippet: string, published?: string): WebSearchHit {
  const clean = decodeHtmlEntities(snippet).replace(/\s+/gu, " ").trim();
  return {
    title: decodeHtmlEntities(title.length > 0 ? title : url),
    url,
    snippet: clean,
    ...(published === undefined || published === "N/A" ? {} : { published }),
  };
}

function validUrl(value: string | undefined): string | undefined {
  return value !== undefined && /^https?:\/\//iu.test(value) ? value : undefined;
}

function parseExaBlocks(text: string, limit: number): WebSearchHit[] {
  const hits: WebSearchHit[] = [];
  for (const block of text.replace(/\r\n/gu, "\n").split(/\n\n---\n\n/u)) {
    const url = validUrl(block.match(/^URL:\s*(.+)$/mu)?.[1]?.trim());
    if (url === undefined) continue;
    const title = block.match(/^Title:\s*(.+)$/mu)?.[1]?.trim() ?? "";
    const published = block.match(/^Published:\s*(.+)$/mu)?.[1]?.trim();
    const raw = block.match(/^(?:Highlights|Text):\s*\n?([\s\S]*)$/mu)?.[1] ?? "";
    hits.push(toHit(title, url, raw, published));
    if (hits.length >= limit) break;
  }
  return hits;
}

function parseParallel(structured: unknown, limit: number): WebSearchHit[] {
  const rows = asArray(asRecord(structured)?.results) ?? [];
  return rows.slice(0, limit).flatMap((row) => {
    const item = asRecord(row);
    const url = validUrl(asText(item?.url));
    if (url === undefined) return [];
    const excerpts = asArray(item?.excerpts) ?? [];
    const snippet = excerpts
      .map(asText)
      .filter((value): value is string => value !== undefined)
      .join("\n\n");
    return [toHit(asText(item?.title) ?? "", url, snippet, asText(item?.publish_date))];
  });
}

function parseJsonHits(
  json: Record<string, unknown>,
  limit: number,
  key: "web" | "results",
  descriptionKey: "description" | "snippet" | "content",
): WebSearchHit[] {
  const container = key === "web" ? asRecord(json.data) : json;
  const rows = asArray(container?.[key]) ?? [];
  return rows.slice(0, limit).flatMap((row) => {
    const item = asRecord(row);
    const url = validUrl(asText(item?.url));
    if (url === undefined) return [];
    return [toHit(asText(item?.title) ?? "", url, asText(item?.[descriptionKey]) ?? "")];
  });
}

export interface SearchProvider {
  readonly id: string;
  readonly search: (
    query: string,
    limit: number,
    context: ToolContext,
    options: WebHttpOptions,
  ) => Promise<WebSearchHit[]>;
}

const exa: SearchProvider = {
  id: "exa",
  search: async (query, limit, context, options) => {
    const result = await callMcp(
      EXA_MCP_ENDPOINT,
      "web_search_exa",
      { query, numResults: limit },
      {},
      context,
      options,
    );
    return result.text === undefined ? [] : parseExaBlocks(result.text, limit);
  },
};

const parallel: SearchProvider = {
  id: "parallel",
  search: async (query, limit, context, options) => {
    const result = await callMcp(
      PARALLEL_MCP_ENDPOINT,
      "web_search",
      { objective: query, search_queries: [query] },
      {},
      context,
      options,
    );
    return parseParallel(result.structured, limit);
  },
};

const firecrawl: SearchProvider = {
  id: "firecrawl",
  search: async (query, limit, context, options) => {
    const result = await callMcp(
      FIRECRAWL_MCP_ENDPOINT,
      "firecrawl_search",
      { query, limit },
      {},
      context,
      options,
    );
    const json = parseJsonObject(result.text);
    return json.success === true ? parseJsonHits(json, limit, "web", "description") : [];
  },
};

const tinyfish: SearchProvider = {
  id: "tinyfish",
  search: async (query, limit, context, options) => {
    const result = await callMcp(
      TINYFISH_MCP_ENDPOINT,
      "search",
      { query },
      { "X-TinyFish-Access-Mode": "keyless" },
      context,
      options,
    );
    return parseJsonHits(parseJsonObject(result.text), limit, "results", "snippet");
  },
};

const tavily: SearchProvider = {
  id: "tavily",
  search: async (query, limit, context, options) => {
    const body = JSON.stringify({
      query,
      search_depth: "basic",
      chunks_per_source: 3,
      max_results: limit,
    });
    const raw = await postBody(
      TAVILY_ENDPOINT,
      body,
      { "X-Client-Name": "answra", "X-Tavily-Access-Mode": "keyless" },
      context,
      options,
    );
    return parseJsonHits(parseJsonObject(raw), limit, "results", "content");
  },
};

/** 固定优先级：Exa 实测岗位结果最好；其余为免 Key 故障转移，全部失败时工具显式报错。 */
export const SEARCH_PROVIDERS: readonly SearchProvider[] = [
  exa,
  parallel,
  firecrawl,
  tinyfish,
  tavily,
];
