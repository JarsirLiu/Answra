/** 服务登录 HTTP：统一超时、envelope 解包与错误分类；不持有 token 或 UI 文案。 */
import { RemoteAuthTransientError, ServiceAuthHttpError } from "./serviceAuthErrors";

const DEFAULT_TIMEOUT_MS = 15_000;

export interface ServiceAuthRequestOptions {
  readonly accessToken?: string;
}

export interface ServiceAuthHttp {
  get(path: string, options?: ServiceAuthRequestOptions): Promise<unknown>;
  post(path: string, body: unknown): Promise<unknown>;
}

export interface ServiceAuthHttpOptions {
  readonly apiBaseUrl: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

export function createServiceAuthHttp({
  apiBaseUrl,
  fetch: fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}: ServiceAuthHttpOptions): ServiceAuthHttp {
  async function request(
    path: string,
    options: {
      readonly method: "GET" | "POST";
      readonly body?: unknown;
      readonly accessToken?: string;
    },
  ): Promise<unknown> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (options.body !== undefined) headers["content-type"] = "application/json";
    if (options.accessToken !== undefined) headers.authorization = `Bearer ${options.accessToken}`;

    let response: Response;
    try {
      response = await fetchImpl(new URL(path, apiBaseUrl).toString(), {
        method: options.method,
        headers,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new RemoteAuthTransientError("无法连接 Answra 登录服务，请稍后重试。", {
        cause: error,
      });
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      throw new ServiceAuthHttpError(
        response.status,
        path,
        envelopeMessage(payload) ?? `登录服务返回 HTTP ${response.status}`,
      );
    }
    if (payload === null) {
      // 成功状态但响应体不是 JSON：属于服务端异常，可重试
      throw new RemoteAuthTransientError("登录服务返回了无效响应。", {
        cause: new ServiceAuthHttpError(response.status, path, "response is not JSON"),
      });
    }
    return unwrapEnvelope(payload, response.status, path);
  }

  return {
    get: (path, options) => request(path, { method: "GET", ...(options ?? {}) }),
    post: (path, body) => request(path, { method: "POST", body }),
  };
}

function unwrapEnvelope(value: unknown, status: number, path: string): unknown {
  if (typeof value === "object" && value !== null && "code" in value && "data" in value) {
    const envelope = value as { code?: unknown; data?: unknown; message?: unknown };
    if (envelope.code !== 0) {
      throw new ServiceAuthHttpError(
        status,
        path,
        typeof envelope.message === "string" ? envelope.message : "登录服务返回业务错误。",
      );
    }
    return envelope.data;
  }
  return value;
}

function envelopeMessage(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const message = (value as { message?: unknown }).message;
  return typeof message === "string" && message !== "" ? message : null;
}
