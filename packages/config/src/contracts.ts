/** 共享客户端配置契约：只放桌面与 CLI 都可复用的非 secret 字段。 */
import type { AsrProtocol, ModelSource, ReasoningLevel, TtsProtocol } from "@answra/shared";

export const CLIENT_CONFIG_VERSION = 1 as const;
export const CLIENT_CONFIG_FILE = "config.json";

export interface LocalModelConfig {
  /** 厂商目录 id；缺省表示自定义端点（旧配置没有这个字段）。 */
  readonly providerId?: string;
  readonly baseUrl: string;
  readonly chatModel: string;
  readonly answerModel?: string;
}

export interface ClientModelConfig {
  /** 桌面端当前选择的来源；CLI 目前只消费 local，未来云端登录再读取该字段。 */
  readonly source: ModelSource;
  /** 当前生效的配置。 */
  readonly local: LocalModelConfig;
  /** 其它已保存的配置，不含当前生效这份；目录厂商身份由 providerId + baseUrl 决定，`custom` 只有一条。 */
  readonly saved?: readonly LocalModelConfig[];
  /**
   * 每个模型各自的推理强度；键由 `reasoningKey(local, model)` 生成。
   * 没有当前模型的键表示不发送参数、由厂商决定。
   * 答题固定 `low`，不读取这里。
   */
  readonly reasoning?: Readonly<Record<string, ReasoningLevel>>;
}

/** 答题的手工扩展参数；不区分来源，云端与本地端点共用。 */
export interface ClientAnswerConfig {
  readonly providerOptions?: Readonly<Record<string, unknown>>;
}

/** 盘上的 TTS provider 配置：不含 Key，Key 在 OS keychain。 */
export interface ClientTtsProviderConfig {
  readonly id: string;
  readonly label: string;
  readonly protocol: TtsProtocol;
  readonly baseUrl: string;
  readonly model: string;
  readonly voice: string;
}

export interface ClientTtsConfig {
  /** 设置页只维护一个 provider，与「模型」分组一致；`null` 表示尚未配置。 */
  readonly provider: ClientTtsProviderConfig | null;
}

/** 盘上的 ASR 配置：不含 Key，Key 在 OS keychain。 */
export interface ClientAsrProviderConfig {
  readonly id: string;
  readonly label: string;
  readonly protocol: AsrProtocol;
  readonly baseUrl: string;
  readonly model: string;
}

export interface ClientAsrConfig {
  /** 未配置 provider 即本地；配置了即用户自带云端模型。 */
  readonly provider: ClientAsrProviderConfig | null;
}

export interface ClientConfig {
  readonly version: typeof CLIENT_CONFIG_VERSION;
  readonly model: ClientModelConfig;
  readonly answer?: ClientAnswerConfig;
  readonly tts?: ClientTtsConfig;
  readonly asr?: ClientAsrConfig;
}

export function defaultClientConfig(): ClientConfig {
  return {
    version: CLIENT_CONFIG_VERSION,
    model: {
      source: "cloud",
      local: { baseUrl: "", chatModel: "" },
    },
  };
}
