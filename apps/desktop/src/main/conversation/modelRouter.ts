import type { LocalModelConfig } from "@answra/config";
import {
  ANSWER_REASONING_DEFAULT,
  type AnswerReasoningLevel,
  answerReasoningProviderOptions,
  authRequiredError,
  type ConversationModelConfig,
  CUSTOM_CHAT_PROVIDER_ID,
  type FeatureId,
  MODEL_REQUIRED_NOTICE,
  type ModelSettings,
  type ModelSettingsView,
  normalizeChatProviderId,
  type SavedModelTarget,
} from "@answra/shared";
import { type StoredModelSettings, toView, validateModelSettings } from "./modelSettings";

/**
 * 模型来源的唯一裁决点：显式二选一，不做优先级兜底。
 *
 * - `local`：用本机保存的 OpenAI 兼容端点，不需要登录，Key 只在本机。
 * - `cloud`：用云端订阅下发的端点，需要登录态与访问令牌。
 *
 * 打包版是否开放本地来源由发布清单里的 `local-model` 功能位决定：
 * 未包含时本地来源在存储层就被折叠成云端，避免绕过订阅；开发态始终允许。
 */

/** 能力来自发布清单的功能位，而不是 profile 名字；开发态始终允许本地来源。 */
export function isLocalModelAvailable(
  isPackaged: boolean,
  features: readonly FeatureId[],
): boolean {
  return !isPackaged || features.includes("local-model");
}

/** 设置存储端口；`ModelSettingsStore` 是主进程实现，测试用内存假件替换。 */
export interface ModelSettingsStorePort {
  init(): Promise<void>;
  read(): StoredModelSettings;
  readSaved(): readonly LocalModelConfig[];
  save(settings: ModelSettings): Promise<void>;
  activateSaved(target: SavedModelTarget): Promise<void>;
  clear(): Promise<void>;
  revealApiKey(): Promise<string | null>;
}

export interface ModelRouterDeps {
  store: ModelSettingsStorePort;
  /** 是否允许选择本地来源（开发态或 answer 打包版为 true）。 */
  localAvailable: boolean;
  cloud: {
    modelConfig(): ConversationModelConfig | null;
    hasSession(): boolean;
    accessToken(options?: { forceRefresh?: boolean }): Promise<string>;
  };
}

export interface ResolvedModel {
  config: ConversationModelConfig;
  accessToken: string;
}

export class ModelRouter {
  constructor(private readonly deps: ModelRouterDeps) {}

  getView(): ModelSettingsView {
    return toView(this.deps.store.read(), this.deps.store.readSaved(), this.deps.localAvailable);
  }

  /** 保存来源与本地端点；打包版拒绝本地来源。 */
  async save(input: unknown): Promise<ModelSettingsView> {
    const settings = validateModelSettings(input);
    if (settings.source === "local" && !this.deps.localAvailable) {
      throw new Error("当前版本仅支持云端订阅");
    }
    await this.deps.store.save(settings);
    return this.getView();
  }

  /** 切换到已保存的厂商配置；目标当前不可用时拒绝。 */
  async activateSaved(input: unknown): Promise<ModelSettingsView> {
    if (!this.deps.localAvailable) throw new Error("当前版本仅支持云端订阅");
    await this.deps.store.activateSaved(validateSavedTarget(input));
    return this.getView();
  }

  async clear(): Promise<ModelSettingsView> {
    await this.deps.store.clear();
    return this.getView();
  }

  async revealApiKey(): Promise<string | null> {
    return this.deps.store.revealApiKey();
  }

  /** 发送门禁：本地来源直接放行（未配置时由 resolve 给出配置提示），云端仍需登录。 */
  canSend(): boolean {
    return this.getView().source === "local" || this.deps.cloud.hasSession();
  }

  /**
   * 机会式解析：用于打开会话这类「不是模型调用」的路径。
   * 没有可用来源时返回 undefined，不抛出用户可见失败；真正的调用仍走 resolve()。
   */
  async resolveIfReady(): Promise<ResolvedModel | undefined> {
    await this.deps.store.init();
    const view = this.getView();
    if (!view.configured) return undefined;
    if (view.source === "cloud" && !this.deps.cloud.hasSession()) return undefined;
    return this.resolve();
  }

  /** 解析本次调用要用的端点与凭据；未登录/未配置时抛错，由渲染层呈现。 */
  async resolve(options?: { forceRefresh?: boolean }): Promise<ResolvedModel> {
    await this.deps.store.init();
    const view = this.getView();
    const settings = this.deps.store.read();
    // 云端端点没有本地厂商身份；只按 OpenAI 兼容的默认字段发 low，不改词典。
    const answerProviderOptions = answerOptionsFor(
      view.source === "local" ? view.providerId : CUSTOM_CHAT_PROVIDER_ID,
      settings.answerReasoning,
      settings.answerProviderOptions,
    );
    if (view.source === "local") {
      if (!view.configured) throw new Error(MODEL_REQUIRED_NOTICE);
      return {
        config: withAnswerProviderOptions(
          {
            chat: { baseUrl: view.baseUrl, model: view.model, auth: "local" },
            answer: { baseUrl: view.baseUrl, model: view.answerModel || view.model, auth: "local" },
          },
          answerProviderOptions,
        ),
        accessToken: (await this.deps.store.revealApiKey()) ?? "",
      };
    }
    const config = this.deps.cloud.modelConfig();
    if (!config) throw authRequiredError();
    return {
      config: withAnswerProviderOptions(config, answerProviderOptions),
      accessToken: await this.deps.cloud.accessToken(options),
    };
  }
}

/** 切换目标只接受厂商 id 与端点：Key 由 account 决定，不从渲染层提交。 */
function validateSavedTarget(input: unknown): SavedModelTarget {
  if (typeof input !== "object" || input === null) throw new Error("模型配置无效");
  const record = input as Record<string, unknown>;
  const baseUrl = typeof record.baseUrl === "string" ? record.baseUrl.trim() : "";
  if (!baseUrl) throw new Error("模型配置缺少端点");
  const providerId = typeof record.providerId === "string" ? record.providerId : "";
  return { providerId: normalizeChatProviderId(providerId), baseUrl };
}

/** 答题端点参数：先按当前 provider 翻译档位，再让手工 providerOptions 覆盖。 */
function answerOptionsFor(
  providerId: string,
  level: AnswerReasoningLevel | undefined,
  manual: Readonly<Record<string, unknown>> | undefined,
): Readonly<Record<string, unknown>> {
  return {
    ...answerReasoningProviderOptions(providerId, level ?? ANSWER_REASONING_DEFAULT),
    ...(manual ?? {}),
  };
}

/**
 * 本地 `config.json` 的答题扩展参数覆盖云端端点声明；只作用于 answer，
 * 不改 chat 或本地端点地址。
 */
function withAnswerProviderOptions(
  config: ConversationModelConfig,
  providerOptions: Readonly<Record<string, unknown>> | undefined,
): ConversationModelConfig {
  if (providerOptions === undefined) return config;
  return {
    ...config,
    answer: {
      ...config.answer,
      providerOptions: { ...config.answer.providerOptions, ...providerOptions },
    },
  };
}
