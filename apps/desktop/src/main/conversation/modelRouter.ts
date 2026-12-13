import {
  ANSWER_REASONING_LEVEL,
  authRequiredError,
  type ConversationModelConfig,
  CUSTOM_CHAT_PROVIDER_ID,
  type FeatureId,
  MODEL_REQUIRED_NOTICE,
  type ModelCatalogView,
  type ModelSettings,
  type ModelSettingsView,
  reasoningProviderOptions,
  type SavedModelTarget,
  withChatProviderProfile,
} from "@answra/shared";
import { listEndpointModels, validateModelCatalogRequest } from "../model/modelCatalog";
import {
  type StoredModelSettings,
  toView,
  validateModelSettings,
  validateSavedTarget,
} from "./modelSettings";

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
  /** 读取共享配置的最新快照；每次调用都应读盘。 */
  snapshot(): Promise<StoredModelSettings>;
  save(settings: ModelSettings): Promise<void>;
  activateSaved(target: SavedModelTarget): Promise<void>;
  clear(): Promise<void>;
  revealApiKey(): Promise<string | null>;
}

export interface ModelRouterDeps {
  store: ModelSettingsStorePort;
  /** 是否允许选择本地来源（开发态或 answer 打包版为 true）。 */
  localAvailable: boolean;
  /**
   * 本地端点请求头里的客户端标识；只用于已知供应商的 profile。
   * 必填：漏传会让 Go 端点静默缺少推荐头，且不会有任何报错。
   */
  clientUserAgent: string;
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

  /** 读取最新配置；每次读盘，CLI 或远程 host 的改动立即生效。 */
  async getView(): Promise<ModelSettingsView> {
    const settings = await this.deps.store.snapshot();
    return toView(settings, this.deps.localAvailable);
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

  /** 切回已保存的厂商配置；目标不存在时由 store 抛出用户可见错误。 */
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

  /** 读取端点模型列表：只读候选，不改配置；Key 由本次请求携带、不落盘。 */
  async listModels(input: unknown): Promise<ModelCatalogView> {
    return { models: await listEndpointModels(validateModelCatalogRequest(input)) };
  }

  /** 发送门禁：本地来源直接放行（未配置时由 resolve 给出配置提示），云端仍需登录。 */
  async canSend(): Promise<boolean> {
    const view = await this.getView();
    return view.source === "local" || this.deps.cloud.hasSession();
  }

  /**
   * 机会式解析：用于打开会话这类「不是模型调用」的路径。
   * 没有可用来源时返回 undefined，不抛出用户可见失败；真正的调用仍走 resolve()。
   */
  async resolveIfReady(): Promise<ResolvedModel | undefined> {
    const view = await this.getView();
    if (!view.configured) return undefined;
    if (view.source === "cloud" && !this.deps.cloud.hasSession()) return undefined;
    return this.resolve();
  }

  /** 解析本次调用要用的端点与凭据；未登录/未配置时抛错，由渲染层呈现。 */
  async resolve(options?: { forceRefresh?: boolean }): Promise<ResolvedModel> {
    const settings = await this.deps.store.snapshot();
    const view = toView(settings, this.deps.localAvailable);
    // 聊天按当前模型自己的设置翻译；云端端点没有本地厂商身份，按 OpenAI 兼容默认字段翻译。
    const providerId = view.source === "local" ? view.providerId : CUSTOM_CHAT_PROVIDER_ID;
    const chatOptions = reasoningProviderOptions(providerId, settings.reasoning);
    // 答题固定 low，不读取用户设置；手工 answer.providerOptions 仍然覆盖答题段。
    const answerOptions = mergeProviderOptions(
      reasoningProviderOptions(providerId, ANSWER_REASONING_LEVEL),
      settings.answerProviderOptions,
    );
    if (view.source === "local") {
      if (!view.configured) throw new Error(MODEL_REQUIRED_NOTICE);
      const chat = withChatProviderProfile(
        { baseUrl: view.baseUrl, model: view.model, auth: "local" },
        { userAgent: this.deps.clientUserAgent },
      );
      const answer = withChatProviderProfile(
        { baseUrl: view.baseUrl, model: view.answerModel || view.model, auth: "local" },
        { userAgent: this.deps.clientUserAgent },
      );
      return {
        config: withProviderOptions({ chat, answer }, { chat: chatOptions, answer: answerOptions }),
        accessToken: (await this.deps.store.revealApiKey()) ?? "",
      };
    }
    const config = this.deps.cloud.modelConfig();
    if (!config) throw authRequiredError();
    return {
      config: withProviderOptions(config, {
        chat: chatOptions,
        answer: answerOptions,
      }),
      accessToken: await this.deps.cloud.accessToken(options),
    };
  }
}

/** 手工覆盖只在答题段生效；两边都空时不制造空 providerOptions。 */
function mergeProviderOptions(
  derived: Readonly<Record<string, unknown>> | undefined,
  manual: Readonly<Record<string, unknown>> | undefined,
): Readonly<Record<string, unknown>> | undefined {
  if (derived === undefined) return manual;
  if (manual === undefined) return derived;
  return { ...derived, ...manual };
}

interface EndpointProviderOptions {
  readonly chat?: Readonly<Record<string, unknown>>;
  readonly answer?: Readonly<Record<string, unknown>>;
}

/** 把推理参数并入端点：保留端点已声明的 providerOptions，只覆盖同名键。 */
function withProviderOptions(
  config: ConversationModelConfig,
  options: EndpointProviderOptions,
): ConversationModelConfig {
  const { chat, answer } = options;
  if (chat === undefined && answer === undefined) return config;
  return {
    ...config,
    ...(chat === undefined
      ? {}
      : {
          chat: {
            ...config.chat,
            providerOptions: { ...config.chat.providerOptions, ...chat },
          },
        }),
    ...(answer === undefined
      ? {}
      : {
          answer: {
            ...config.answer,
            providerOptions: { ...config.answer.providerOptions, ...answer },
          },
        }),
  };
}
