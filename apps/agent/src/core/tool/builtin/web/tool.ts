/** 免 Key 的联网工具：WebSearch（公开搜索结果）与 WebFetch（公开网页正文）。 */
import type { JSONSchema7 } from "ai";
import { DEFAULT_CONTEXT_BUDGET_POLICY } from "../../../context/budget";
import {
  defineTool,
  type ToolContext,
  type ToolEntry,
  type ToolFailureCode,
  type ToolHandlerFailure,
} from "../../contracts";
import { WEB_FETCH_TOOL_ID, WEB_SEARCH_TOOL_ID } from "../../ids";
import { WEB_FETCH_TOOL_NAME, WEB_SEARCH_TOOL_NAME } from "../../names";
import { decodeHtmlEntities, formatSearchResults, normalizeText, type WebSearchHit } from "./html";
import { htmlToMarkdown } from "./htmlMarkdown";
import {
  fetchWebText,
  type WebHttpOptions,
  WebRequestError,
  type WebRequestErrorCode,
} from "./http";
import { SEARCH_PROVIDERS, type SearchProvider } from "./searchProviders";

export const WEB_SEARCH_DEFAULT_LIMIT = 5;
export const WEB_SEARCH_MAX_LIMIT = 10;
export const WEB_QUERY_MAX_CHARS = 200;
export const WEB_URL_MAX_CHARS = 2048;
export const WEB_FETCH_MIN_CHARS = 1000;
/**
 * 单次抓取的正文预算直接挂在上下文预算上，而不是拍一个固定数。
 * 256k 窗口下压缩后软目标为 16000 token，中文按最坏 1 token/字折算：默认取一半（8000 字符），
 * 连续抓两个页面约占压缩后目标，不会一次把上下文吃满；硬上限对齐其他工具的 20k house budget。
 */
export const WEB_FETCH_DEFAULT_MAX_CHARS = Math.floor(
  DEFAULT_CONTEXT_BUDGET_POLICY.postCompactTarget / 2,
);
export const WEB_FETCH_MAX_CHARS =
  DEFAULT_CONTEXT_BUDGET_POLICY.postCompactTarget + DEFAULT_CONTEXT_BUDGET_POLICY.summaryMaxTokens;

/** WebFetch 的单次请求超时；它只发一次请求，沿用原预算。 */
const WEB_FETCH_TIMEOUT_MS = 25_000;
/** 单个搜索 provider 的超时：连上但不响应时快速放弃，把剩余预算留给下一家。 */
const WEB_PROVIDER_TIMEOUT_MS = 8_000;
/**
 * WebSearch 工具级兜底超时。必须大于 WEB_PROVIDER_TIMEOUT_MS × provider 数（当前 5 × 8s = 40s），
 * 否则 executor 的整体超时会抢在最后一家之前 abort，把「换下一家」掐断。
 */
const WEB_SEARCH_TOOL_TIMEOUT_MS = 45_000;
const WEB_MAX_BYTES = 2 * 1024 * 1024;
const WEB_MAX_REDIRECTS = 5;
// WebFetch 用真实桌面 UA 换取站点的标准响应，避免被精简页/跳转页挡住；只是请求头，不启动浏览器。
const WEB_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** WebSearch 的模型可见字符上限；结果条数与摘要长度都由它兜底。 */
const WEB_SEARCH_MAX_MODEL_CHARS = 24_000;
/** 搜索 provider 返回的是整段正文；单条摘要压到这个长度，既有可读内容又不会两页吃满预算。 */
const SEARCH_SNIPPET_MAX_CHARS = 1_200;
/**
 * `max_chars` 按字符计数，而执行器的 `maxOutputBytes` 与 resultBudget 按 UTF-8 字节计数。
 * 一个 UTF-16 码元最多占 4 字节（中文 3 字节），再留出前缀与截断提示的包装余量，
 * 否则长中文页面会被执行器判成 output-too-large 而不是正常截断。
 */
const WEB_OUTPUT_BYTES_PER_CHAR = 4;
const WEB_OUTPUT_PACKAGING_RESERVE_BYTES = 4_096;

export interface WebSearchInput {
  readonly query: string;
  readonly limit?: number;
}

export interface WebFetchInput {
  readonly url: string;
  readonly max_chars?: number;
}

export interface WebToolsOptions {
  /** 仅用于测试注入；生产走全局 fetch。 */
  readonly fetch?: typeof fetch;
  /** 仅用于测试注入；传空数组可关闭全部搜索 provider，用来验证全失败路径。 */
  readonly searchProviders?: readonly SearchProvider[];
  /** 仅用于测试注入；缩短以验证挂起 provider 的故障转移。 */
  readonly searchProviderTimeoutMs?: number;
  /** 宿主是否同时注册 BrowserUse；只影响描述里的路由提示，不改变工具行为。 */
  readonly hasBrowserTool?: boolean;
}

/**
 * WebFetch 的模型文本仍由 formatModelContent 生成；元数据只通过 exposeOutput
 * 进入 UI 事件，不把 HTTP 状态或字节数塞进模型可见内容。
 */
export interface WebFetchOutput {
  readonly url: string;
  readonly text: string;
  readonly charset: string;
  readonly bytes: number;
  readonly status: number;
  readonly statusText: string;
  readonly responseTruncated: boolean;
  readonly textTruncated: boolean;
  readonly empty: boolean;
}

export interface WebTools {
  readonly webSearch: ToolEntry<WebSearchInput, string>;
  readonly webFetch: ToolEntry<WebFetchInput, WebFetchOutput>;
}

/** 两个工具共用的运行期依赖；注入点只在 createWebTools。 */
interface WebRuntime {
  /** WebFetch 用；超时为 WEB_FETCH_TIMEOUT_MS。 */
  readonly httpOptions: WebHttpOptions;
  /** WebSearch provider 用；超时为 WEB_PROVIDER_TIMEOUT_MS，与工具级兜底分开。 */
  readonly searchHttpOptions: WebHttpOptions;
  readonly searchProviders: readonly SearchProvider[];
  readonly hasBrowserTool: boolean;
}

/** 搜索/抓取只负责取信息；是否提内置浏览器决定描述里能否点名 BrowserUse。 */
function webSearchDescription(hasBrowserTool: boolean): string {
  return [
    "联网搜索公开网页信息，返回标题、链接和摘要，用于获取训练数据截止后的最新信息；无需 API Key。本工具只搜索信息，不打开或操作页面。",
    `当前年份是 ${new Date().getFullYear()}，搜索最新信息时带上年份。`,
    "`limit` 控制返回条数，默认 5，最多 10。",
    "用「岗位名 + 招聘」这类短关键词；不要堆砌品牌名、年份或多个限定词，也别用 site: 语法。",
    "结果带正文摘要与发布时间；需要完整正文时，用 WebFetch 抓取结果里的链接。",
    "不访问需要登录的页面；搜索失败时换关键词重试，不要编造结果。",
    hasBrowserTool
      ? "需要打开页面、执行 JavaScript、点击或填写时用 BrowserUse；需要操作用户真实、已登录的 Chrome/Edge 时，用 Skill 工具加载 browser-skill。"
      : "需要打开页面、点击或填写时，用 Skill 工具加载 browser-skill（真实浏览器）。",
  ].join("\n");
}

function webFetchDescription(hasBrowserTool: boolean): string {
  return [
    "抓取公开网页并提取 Markdown 正文，输入必须是 http(s) URL，无需 API Key。本工具只读取公开静态正文，不执行页面脚本。",
    `\`max_chars\` 控制返回正文长度，默认 ${WEB_FETCH_DEFAULT_MAX_CHARS} 字符，最多 ${WEB_FETCH_MAX_CHARS}；连续抓取多个页面时用较小值，避免占满上下文预算。`,
    "URL 来自 WebSearch 结果或用户明确提供的地址；不访问本机、内网或需要登录的页面。",
    "保留标题、链接、列表、代码块与表格结构；脚本、样式和隐藏内容会被丢弃。",
    "返回内容可能被截断；非 UTF-8 页面按 charset 或 meta charset 解码，UTF-8 失败时回退 GBK。",
    hasBrowserTool
      ? "动态页面、需要点击/填写或要截图时用 BrowserUse；需要操作用户真实、已登录的 Chrome/Edge 时，用 Skill 工具加载 browser-skill。"
      : "需要登录或交互的站点用 Skill 工具加载 browser-skill。",
  ].join("\n");
}

const WEB_SEARCH_INPUT_SCHEMA: JSONSchema7 = {
  type: "object",
  properties: {
    query: { type: "string", minLength: 1, maxLength: WEB_QUERY_MAX_CHARS },
    limit: { type: "integer", minimum: 1, maximum: WEB_SEARCH_MAX_LIMIT },
  },
  required: ["query"],
  additionalProperties: false,
};

const WEB_FETCH_INPUT_SCHEMA: JSONSchema7 = {
  type: "object",
  properties: {
    url: { type: "string", minLength: 1, maxLength: WEB_URL_MAX_CHARS },
    max_chars: {
      type: "integer",
      minimum: WEB_FETCH_MIN_CHARS,
      maximum: WEB_FETCH_MAX_CHARS,
    },
  },
  required: ["url"],
  additionalProperties: false,
};

function failure(code: ToolFailureCode, message: string): ToolHandlerFailure {
  return { ok: false, code, message };
}

/** 浏览器侧错误码到工具失败码的唯一映射；新增错误码必须在这里表态。 */
const WEB_FAILURE_CODES: Readonly<Record<WebRequestErrorCode, ToolFailureCode>> = {
  "invalid-url": "invalid-input",
  "blocked-address": "invalid-input",
  "unsupported-content-type": "handler-failed",
  "http-error": "handler-failed",
  "invalid-response": "handler-failed",
  network: "handler-failed",
  timeout: "timeout",
  aborted: "aborted",
};

function toHandlerFailure(error: unknown): ToolHandlerFailure {
  if (error instanceof WebRequestError) {
    return failure(WEB_FAILURE_CODES[error.code], error.message);
  }
  return failure("handler-failed", error instanceof Error ? error.message : "网络请求失败");
}

function validateLimit(value: unknown): ToolHandlerFailure | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    return failure("invalid-input", "limit 必须是整数");
  }
  if (value < 1 || value > WEB_SEARCH_MAX_LIMIT) {
    return failure("invalid-input", `limit 必须在 1 到 ${WEB_SEARCH_MAX_LIMIT} 之间`);
  }
  return undefined;
}

function validateMaxChars(value: unknown): ToolHandlerFailure | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    return failure("invalid-input", "max_chars 必须是整数");
  }
  if (value < WEB_FETCH_MIN_CHARS || value > WEB_FETCH_MAX_CHARS) {
    return failure(
      "invalid-input",
      `max_chars 必须在 ${WEB_FETCH_MIN_CHARS} 到 ${WEB_FETCH_MAX_CHARS} 之间`,
    );
  }
  return undefined;
}

function validateWebSearchInput(input: unknown): ToolHandlerFailure | undefined {
  if (typeof input !== "object" || input === null)
    return failure("invalid-input", "输入必须是对象");
  const candidate = input as { query?: unknown; limit?: unknown };
  if (typeof candidate.query !== "string" || candidate.query.trim().length === 0) {
    return failure("invalid-input", "query 必须是非空字符串");
  }
  if (candidate.query.length > WEB_QUERY_MAX_CHARS) {
    return failure("invalid-input", `query 不能超过 ${WEB_QUERY_MAX_CHARS} 个字符`);
  }
  return validateLimit(candidate.limit);
}

function validateWebFetchInput(input: unknown): ToolHandlerFailure | undefined {
  if (typeof input !== "object" || input === null)
    return failure("invalid-input", "输入必须是对象");
  const candidate = input as { url?: unknown; max_chars?: unknown };
  if (typeof candidate.url !== "string" || candidate.url.trim().length === 0) {
    return failure("invalid-input", "url 必须是非空字符串");
  }
  if (candidate.url.length > WEB_URL_MAX_CHARS) {
    return failure("invalid-input", `url 不能超过 ${WEB_URL_MAX_CHARS} 个字符`);
  }
  return validateMaxChars(candidate.max_chars);
}

function compactHits(hits: readonly WebSearchHit[]): WebSearchHit[] {
  return hits.map((hit) => {
    const clipped = truncateByChars(hit.snippet, SEARCH_SNIPPET_MAX_CHARS);
    return clipped === undefined ? hit : { ...hit, snippet: `${clipped}\n[摘要已截断]` };
  });
}

async function executeWebSearch(
  input: WebSearchInput,
  context: ToolContext,
  runtime: WebRuntime,
): Promise<string | ToolHandlerFailure> {
  try {
    const query = input.query.trim();
    const limit = input.limit ?? WEB_SEARCH_DEFAULT_LIMIT;
    for (const provider of runtime.searchProviders) {
      try {
        const hits = await provider.search(query, limit, context, runtime.searchHttpOptions);
        if (hits.length > 0) return formatSearchResults(query, compactHits(hits));
      } catch (error) {
        // 用户取消时立即收口，不继续打下一家；其他失败静默换下一家。
        if (context.signal.aborted) throw error;
      }
    }
    return failure("handler-failed", "所有搜索服务均不可用，请稍后重试");
  } catch (error) {
    return toHandlerFailure(error);
  }
}

/**
 * 按码点截断，避免把 emoji 等代理对切一半。
 * 不用 Array.from：一个 2 MiB 页面渲染后可能有数百万码元，一次性建数组会造成明显 GC 尖峰。
 */
function truncateByChars(text: string, maxChars: number): string | undefined {
  if (text.length <= maxChars) return undefined;
  let count = 0;
  for (let index = 0; index < text.length; ) {
    const code = text.codePointAt(index);
    if (code === undefined) break;
    if (count === maxChars) return text.slice(0, index);
    count += 1;
    index += code > 0xffff ? 2 : 1;
  }
  return undefined;
}

async function executeWebFetch(
  input: WebFetchInput,
  context: ToolContext,
  runtime: WebRuntime,
): Promise<WebFetchOutput | ToolHandlerFailure> {
  try {
    const page = await fetchWebText(input.url.trim(), context, runtime.httpOptions);
    const maxChars = input.max_chars ?? WEB_FETCH_DEFAULT_MAX_CHARS;
    const text = /html/i.test(page.contentType)
      ? // 渲染期提前停笔的预算（UTF-16 码元）；模型可见长度仍由下面的码点截断精确控制。
        htmlToMarkdown(page.text, page.finalUrl, maxChars * 2 + 512)
      : normalizeText(decodeHtmlEntities(page.text));
    const truncatedAt = truncateByChars(text, maxChars);
    const textTruncated = truncatedAt !== undefined;
    const body = textTruncated ? `${truncatedAt}\n[内容已截断]` : text;
    return {
      url: page.finalUrl,
      text: text.length === 0 ? `页面没有可提取的文本：${page.finalUrl}` : body,
      charset: page.charset,
      bytes: page.bytes,
      status: page.status,
      statusText: page.statusText,
      responseTruncated: page.truncated,
      textTruncated,
      empty: text.length === 0,
    };
  } catch (error) {
    return toHandlerFailure(error);
  }
}

function formatWebFetchModelContent(output: WebFetchOutput): string {
  if (output.empty) return output.text;
  const note = output.responseTruncated ? "（响应过大，抓取时已截断）" : "";
  return `抓取 ${output.url}${note}：\n${output.text}`;
}

function createWebSearchTool(runtime: WebRuntime): ToolEntry<WebSearchInput, string> {
  return defineTool<WebSearchInput, string>({
    id: WEB_SEARCH_TOOL_ID,
    metadata: {
      name: WEB_SEARCH_TOOL_NAME,
      description: webSearchDescription(runtime.hasBrowserTool),
      readOnly: true,
      destructive: false,
      concurrentSafe: true,
      sideEffectScope: "network",
      timeoutMs: WEB_SEARCH_TOOL_TIMEOUT_MS,
      maxOutputBytes:
        WEB_SEARCH_MAX_MODEL_CHARS * WEB_OUTPUT_BYTES_PER_CHAR + WEB_OUTPUT_PACKAGING_RESERVE_BYTES,
      resultBudget: {
        strategy: "truncate",
        maxModelChars: WEB_SEARCH_MAX_MODEL_CHARS + WEB_OUTPUT_PACKAGING_RESERVE_BYTES,
      },
    },
    inputSchema: WEB_SEARCH_INPUT_SCHEMA,
    validateInput: validateWebSearchInput,
    exposeOutput: true,
    formatModelContent: (output) => output,
    handler: (input, context) => executeWebSearch(input, context, runtime),
  });
}

function createWebFetchTool(runtime: WebRuntime): ToolEntry<WebFetchInput, WebFetchOutput> {
  return defineTool<WebFetchInput, WebFetchOutput>({
    id: WEB_FETCH_TOOL_ID,
    metadata: {
      name: WEB_FETCH_TOOL_NAME,
      description: webFetchDescription(runtime.hasBrowserTool),
      readOnly: true,
      destructive: false,
      concurrentSafe: true,
      sideEffectScope: "network",
      timeoutMs: WEB_FETCH_TIMEOUT_MS,
      maxOutputBytes:
        WEB_FETCH_MAX_CHARS * WEB_OUTPUT_BYTES_PER_CHAR + WEB_OUTPUT_PACKAGING_RESERVE_BYTES,
      resultBudget: {
        strategy: "truncate",
        maxModelChars: WEB_FETCH_MAX_CHARS + WEB_OUTPUT_PACKAGING_RESERVE_BYTES,
      },
    },
    inputSchema: WEB_FETCH_INPUT_SCHEMA,
    validateInput: validateWebFetchInput,
    exposeOutput: true,
    formatModelContent: formatWebFetchModelContent,
    handler: (input, context) => executeWebFetch(input, context, runtime),
  });
}

/** 建两个网络工具；它们只在被领域 policy 授权后才进入模型请求。 */
export function createWebTools(options: WebToolsOptions = {}): WebTools {
  const httpOptions: WebHttpOptions = {
    fetch: options.fetch ?? globalThis.fetch,
    timeoutMs: WEB_FETCH_TIMEOUT_MS,
    maxBytes: WEB_MAX_BYTES,
    maxRedirects: WEB_MAX_REDIRECTS,
    userAgent: WEB_USER_AGENT,
  };
  const runtime: WebRuntime = {
    httpOptions,
    searchHttpOptions: {
      ...httpOptions,
      timeoutMs: options.searchProviderTimeoutMs ?? WEB_PROVIDER_TIMEOUT_MS,
    },
    searchProviders: options.searchProviders ?? SEARCH_PROVIDERS,
    hasBrowserTool: options.hasBrowserTool ?? false,
  };
  return {
    webSearch: createWebSearchTool(runtime),
    webFetch: createWebFetchTool(runtime),
  };
}
