/**
 * 本地端点的 OpenAI 兼容 `/models` 读取：只做地址归一、请求、超时与响应校验。
 *
 * 不读配置、不写盘、不缓存、不打日志；Key 只用于本次请求的鉴权头。
 * CLI 有自己的同能力 adapter（`apps/cli/src/adapters`），两端不共享请求代码。
 */
import { type ModelCatalogRequest, normalizeModelEndpoint, parseModelIds } from "@answra/shared";

const DEFAULT_TIMEOUT_MS = 5_000;

/** 响应只需要这三个字段；不依赖完整 `Response` 类型，便于测试注入。 */
interface CatalogResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

export type CatalogFetch = (
  url: string,
  init: {
    readonly headers: Readonly<Record<string, string>>;
    readonly signal: AbortSignal;
  },
) => Promise<CatalogResponse>;

export interface ModelCatalogOptions {
  readonly fetchImpl?: CatalogFetch;
  readonly timeoutMs?: number;
}

/** 入参来自渲染层：只接受 http(s) 完整地址，Key 缺省按空串处理。 */
export function validateModelCatalogRequest(input: unknown): ModelCatalogRequest {
  if (typeof input !== "object" || input === null) {
    throw new Error("读取模型列表的参数无效。");
  }
  const record = input as Record<string, unknown>;
  const baseUrl = record.baseUrl;
  if (typeof baseUrl !== "string" || baseUrl.trim() === "") {
    throw new Error("请先填写端点地址。");
  }
  const url = parseHttpUrl(baseUrl);
  const apiKey = record.apiKey;
  if (apiKey !== undefined && typeof apiKey !== "string") {
    throw new Error("读取模型列表的参数无效。");
  }
  return { baseUrl: url, apiKey: typeof apiKey === "string" ? apiKey : "" };
}

/** 读取端点模型 ID；HTTP 失败、超时与坏响应都抛出可直接展示的中文错误。 */
export async function listEndpointModels(
  request: ModelCatalogRequest,
  options: ModelCatalogOptions = {},
): Promise<string[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const apiKey = request.apiKey.trim();
  const headers: Record<string, string> = { Accept: "application/json" };
  if (apiKey !== "") headers.Authorization = `Bearer ${apiKey}`;

  try {
    const response = await fetchImpl(`${request.baseUrl}/models`, {
      headers,
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`读取模型列表失败：HTTP ${response.status}`);
    }
    const models = parseModelIds(await response.json());
    if (models === undefined) {
      throw new Error("读取模型列表失败：响应格式不正确。");
    }
    return models;
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("读取模型列表超时，请检查端点是否可达。");
    }
    throw error instanceof Error ? error : new Error("读取模型列表失败。");
  } finally {
    clearTimeout(timer);
  }
}

function parseHttpUrl(value: string): string {
  const normalized = normalizeModelEndpoint(value);
  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    throw new Error("端点地址无效，请填写完整的 http(s) 地址。");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("端点地址无效，请填写完整的 http(s) 地址。");
  }
  return normalized;
}
