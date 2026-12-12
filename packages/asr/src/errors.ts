/**
 * 错误归一：所有失败都变成带稳定 code 的 AsrProviderError。
 *
 * code 与 retryable 来自 `@answra/shared/asr` 与包内码，宿主只做一次映射，
 * 不二次分类；错误信息不含 Key、完整响应正文或内部地址。
 */
import { isRetryableTranscriptionErrorCode } from "@answra/shared/asr";
import {
  type AsrProviderErrorCode,
  DEFAULT_ASR_TIMEOUT_MS,
  isTranscriptionError,
} from "./contracts";

export class AsrProviderError extends Error {
  readonly code: AsrProviderErrorCode;
  readonly retryable: boolean;
  /** HTTP 状态码；仅用于诊断，不进入 transcript 事件。 */
  readonly status?: number;

  constructor(
    code: AsrProviderErrorCode,
    message: string,
    options?: { cause?: unknown; status?: number },
  ) {
    super(message, options);
    this.name = "AsrProviderError";
    this.code = code;
    this.retryable = isTranscriptionError(code) ? isRetryableTranscriptionErrorCode(code) : false;
    this.status = options?.status;
  }
}

export function isAsrProviderError(value: unknown): value is AsrProviderError {
  return value instanceof AsrProviderError;
}

export function notConfiguredError(): AsrProviderError {
  return new AsrProviderError("not-configured", "未配置云端 ASR provider。");
}

export function abortedError(): AsrProviderError {
  return new AsrProviderError("cancelled", "转录已取消。");
}

/** HTTP 状态码到稳定错误码；不判断厂商业务码。 */
export function httpStatusError(status: number, detail: string): AsrProviderError {
  const suffix = detail === "" ? "" : `：${detail}`;
  const message = `ASR 服务返回 HTTP ${status}${suffix}`;
  if (status === 401 || status === 403)
    return new AsrProviderError("unauthorized", message, { status });
  if (status === 408 || status === 504) return new AsrProviderError("timeout", message, { status });
  if (status === 429 || status === 503 || status >= 500) {
    return new AsrProviderError("provider-unavailable", message, { status });
  }
  if (status === 413) return new AsrProviderError("audio-too-long", message, { status });
  return new AsrProviderError("provider-error", message, { status });
}

/**
 * 组合取消信号：外部取消与超时各自保留原始 reason，
 * 便于把「用户取消」和「超时」区分开。
 */
export function createRequestSignal(
  source: AbortSignal | undefined,
  timeoutMs: number = DEFAULT_ASR_TIMEOUT_MS,
): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return source === undefined ? timeout : AbortSignal.any([source, timeout]);
}

/** fetch 抛错归一；必须传入实际使用的 signal 才能区分超时与取消。 */
export function mapRequestError(error: unknown, signal: AbortSignal): AsrProviderError {
  if (isAsrProviderError(error)) return error;
  if (error instanceof DOMException) {
    if (error.name === "TimeoutError") {
      return new AsrProviderError("timeout", "ASR 转录超时。", { cause: error });
    }
    if (error.name === "AbortError") return abortedError();
  }
  if (signal.reason instanceof DOMException && signal.reason.name === "TimeoutError") {
    return new AsrProviderError("timeout", "ASR 转录超时。", { cause: error });
  }
  const detail = error instanceof Error && error.message ? `：${error.message}` : "";
  return new AsrProviderError("provider-unavailable", `无法连接 ASR 服务${detail}`, {
    cause: error,
  });
}

/** 读取错误响应正文的一小段用于诊断；避免把长响应塞进错误。 */
export async function readErrorDetail(response: Response): Promise<string> {
  try {
    const text = (await response.text()).trim();
    return text.length > 200 ? `${text.slice(0, 200)}…` : text;
  } catch {
    return "";
  }
}
