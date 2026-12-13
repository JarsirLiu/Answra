/**
 * CLI 模型设置域的端口与跨层 DTO；不依赖 fs、Ink、argv 或会话生命周期。
 * 唯一文件实现位于 `apps/cli/src/adapters/sharedModelStore.ts`，由 `main.ts` 注入。
 */
import type { ClientConfig, LocalModelConfig } from "@answra/config";
import type {
  ConversationModelConfig,
  ModelSource,
  ReasoningLevel,
  SavedModelSummary,
  SavedModelTarget,
} from "@answra/shared";

/**
 * 单次解析中的一层覆盖。字段缺省表示继续向下一层查找，空字符串视为未提供。
 * 不包含 API Key：凭据由命令层从环境变量或参数注入，不进入模型设置域。
 */
export interface ModelOverrides {
  readonly baseUrl?: string;
  readonly chatModel?: string;
}

/**
 * 用户通过 `answra config set` 或 `/model add` 提交的本地模型；不含 secret。
 *
 * `providerId` 显式给出时按该身份落盘（`custom` 可指向任意端点，包括目录官方
 * 地址）；缺省时由 `mergeLocalModel` 按端点反查。
 */
export interface LocalModelInput {
  readonly providerId?: string;
  readonly baseUrl: string;
  readonly chatModel: string;
  readonly answerModel?: string;
}

/** 无 secret 的模型设置摘要，供 `config show` 与 `/model` 展示。 */
export interface ModelSettingsSnapshot {
  readonly source: ModelSource;
  readonly local: LocalModelConfig;
  /** 当前 chat 模型的推理强度；缺省表示不发送参数、由厂商决定。 */
  readonly reasoning?: ReasoningLevel;
  readonly configured: boolean;
}

/** 厂商列表：当前项单独给出，`saved` 只放当前项之外的已保存配置。 */
export interface SavedModelList {
  readonly current?: SavedModelSummary;
  readonly saved: readonly SavedModelSummary[];
}

/**
 * 按厂商寻址的模型 Key 端口：显式给出 providerId，不依赖当前生效配置。
 *
 * `/provider` 用它展示每家厂商的 Key 状态并就地修改；远程目标的 Key 归 host，
 * 不提供该端口。
 */
export interface ProviderKeyStore {
  /** 该厂商是否已保存 Key；实现可以把旧版单账户 Key 只计入当前厂商。 */
  has(providerId: string): Promise<boolean>;
  /** 写入或清除该厂商的 Key；空字符串表示清除。 */
  set(providerId: string, apiKey: string): Promise<void>;
}

/**
 * 共享配置文件端口。实现只做 `@answra/config` 的读写，不解释优先级或 source；
 * 合并与校验策略由 `ModelSettings` 维护，避免第二个写者分叉。
 */
export interface ModelSettingsStore {
  read(): Promise<ClientConfig | null>;
  write(config: ClientConfig): Promise<void>;
  /** 基于磁盘最新内容做读-改-写：只改 model 段，tts/asr 必须原样保留。 */
  update(update: (current: ClientConfig | null) => ClientConfig): Promise<ClientConfig>;
}

/**
 * 模型设置应用服务端口。命令层与 TUI 只依赖这个接口：
 *
 * - `resolve`：按传入顺序逐字段取第一个非空覆盖，最后回退到共享 `model.local`；
 * - `addLocal`：校验并写入共享本地模型，把 `source` 切到 `local`；
 * - `switchChatModel`：在已配置的本地端点上替换 chat 模型并持久化；
 * - `setReasoning`：设置聊天与答题共用的推理强度，按当前厂商校验后持久化；
 * - `clearLocal`：清空共享 `model.local`，把 `source` 置回 `cloud`；
 * - `savedModels`：列出当前项与其它已保存配置，切厂商前展示；
 * - `activateSaved`：按 `providerId + baseUrl` 切到已保存条目；
 * - `snapshot`：返回无 secret 摘要，不读环境变量。
 *
 * 实现不得保存或返回 API Key；凭据由命令层从 env/flag 注入会话。
 */
export interface ModelSettings {
  resolve(overrides: readonly ModelOverrides[]): Promise<ConversationModelConfig>;
  snapshot(): Promise<ModelSettingsSnapshot>;
  addLocal(input: LocalModelInput): Promise<ConversationModelConfig>;
  switchChatModel(chatModel: string): Promise<ConversationModelConfig>;
  setReasoning(level: ReasoningLevel | undefined): Promise<ConversationModelConfig>;
  clearLocal(): Promise<void>;
  savedModels(): Promise<SavedModelList>;
  activateSaved(target: SavedModelTarget): Promise<ConversationModelConfig>;
}
