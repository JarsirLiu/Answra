/**
 * ASR 跨进程契约：只放稳定、可序列化的类型与常量。
 *
 * wire 格式（WAV 头、Base64、厂商请求字段）留在 `@answra/asr` 的协议适配器里，
 * 不进入这里；API Key 永远不进入任何 DTO。
 */

/** 转录协议（wire 格式）。新增协议 = 新增 adapter + 注册表一行 + 这里加一个值。 */
export const ASR_PROTOCOLS = ["openai-transcriptions", "mimo-chat-audio", "deepseek-asr"] as const;
export type AsrProtocol = (typeof ASR_PROTOCOLS)[number];

/**
 * 没有「本地/云端」开关：未配置 provider 走内置本地模型，配置了 provider 即云端。
 * 与 TTS 同形——这是用户显式选择，不是隐式 fallback；Key 缺失时会话启动显式失败。
 */

/** 契约版本：加字段兼容，改语义必须升版本。 */
export const ASR_CONTRACT_VERSION = 1 as const;

/** provider id 会拼进 keychain account，只允许小写字母、数字与连字符。 */
export const ASR_PROVIDER_ID_MAX = 32;
export const ASR_PROVIDER_ID_PATTERN = new RegExp(`^[a-z0-9-]{1,${ASR_PROVIDER_ID_MAX}}$`);

/**
 * 稳定转录错误码：UI 只判断 code，不解析 message。
 *
 * 这份词汇原先定义在 `apps/agent/src/interview/contracts.ts`，但它已出现在
 * transcript 事件里，属于跨进程词汇，现由 shared 独占，agent 与 `@answra/asr`
 * 共用同一份，避免两套码映射。
 */
export const TRANSCRIPTION_ERROR_CODES = [
  "invalid-audio",
  "audio-too-short",
  "audio-too-long",
  "queue-full",
  "timeout",
  "unauthorized",
  "provider-unavailable",
  "provider-error",
  "cancelled",
] as const;
export type TranscriptionErrorCode = (typeof TRANSCRIPTION_ERROR_CODES)[number];

const RETRYABLE_TRANSCRIPTION_ERROR_CODES: ReadonlySet<TranscriptionErrorCode> = new Set([
  "timeout",
  "provider-unavailable",
]);

/** 只表示调用方能否安全重试，不代表 provider 状态未变。 */
export function isRetryableTranscriptionErrorCode(code: TranscriptionErrorCode): boolean {
  return RETRYABLE_TRANSCRIPTION_ERROR_CODES.has(code);
}

/** provider 能做什么：由 adapter 常量声明，不来自远端探测。 */
export interface AsrProviderCapabilities {
  readonly streaming: boolean;
  /** 支持的语言提示；空数组表示自动检测，不接受语言参数。 */
  readonly languages: readonly string[];
  /** 单次请求的 WAV 字节上限；编排层据此拒绝超长段。 */
  readonly maxBytes: number;
  readonly supportsLanguageHint: boolean;
}

/** 渲染层可见的 provider 摘要（真 Key 只以 `hasApiKey` 表示）。 */
export interface AsrProviderConfig {
  readonly id: string;
  readonly label: string;
  readonly protocol: AsrProtocol;
  readonly baseUrl: string;
  readonly model: string;
  readonly hasApiKey: boolean;
  readonly capabilities: AsrProviderCapabilities;
}

/** 保存 provider 的入参；`apiKey` 留空表示沿用已保存的 Key。 */
export interface AsrProviderDraft {
  readonly id: string;
  readonly label: string;
  readonly protocol: AsrProtocol;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey?: string;
}

/** 设置页的 ASR 视图：一个可选 provider；未配置即本地。 */
export interface AsrSettingsView {
  readonly provider: AsrProviderConfig | null;
}

/** 保存设置；不传字段表示保持原值，`apiKey` 留空表示沿用已保存的 Key。 */
export interface AsrSettingsPatch {
  readonly provider?: AsrProviderDraft | null;
}

/**
 * desktop main → agent worker 的按会话转录配置。
 *
 * 这是唯一携带明文 Key 的跨进程 DTO：只在 desktop main 内存解密后经 worker
 * 命令下发，不进 renderer、不进 argv/env、不写盘、不进日志；renderer 侧 DTO
 * 一律用 `AsrProviderConfig` 的 `hasApiKey` 表示凭据存在性。
 */
export interface AsrTranscriptionConfig {
  readonly protocol: AsrProtocol;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
}

export function isAsrProtocol(value: unknown): value is AsrProtocol {
  return typeof value === "string" && (ASR_PROTOCOLS as readonly string[]).includes(value);
}

export function isAsrProviderId(value: string): boolean {
  return ASR_PROVIDER_ID_PATTERN.test(value);
}

export function isTranscriptionErrorCode(value: unknown): value is TranscriptionErrorCode {
  return (
    typeof value === "string" && (TRANSCRIPTION_ERROR_CODES as readonly string[]).includes(value)
  );
}
