/** CLI 模型设置应用服务：实现 ModelSettings 端口，只组合共享纯函数与文件端口。 */
import {
  activateLocalModel,
  type ClientConfig,
  type ClientModelConfig,
  defaultClientConfig,
  findSavedLocalModel,
  isEmptyLocalModel,
  type LocalModelConfig,
  localModelReasoningKey,
  mergeLocalModel,
  modelReasoning,
  normalizeLocalModel,
  savedModelSummary,
  withModelReasoning,
} from "@answra/config";
import {
  type ConversationModelConfig,
  type ReasoningLevel,
  reasoningForProvider,
  reasoningOptions,
  SAVED_MODEL_NOT_FOUND,
  type SavedModelTarget,
} from "@answra/shared";
import type {
  LocalModelInput,
  ModelOverrides,
  ModelSettings,
  ModelSettingsSnapshot,
  ModelSettingsStore,
  SavedModelList,
} from "./ports";
import { resolveLocalModel } from "./precedence";
import { reasoningProviderId } from "./reasoning";
import { selectChatModel, selectLocalModel } from "./selection";

export class ModelSettingsService implements ModelSettings {
  constructor(private readonly store: ModelSettingsStore) {}

  async resolve(overrides: readonly ModelOverrides[]): Promise<ConversationModelConfig> {
    const config = await this.load();
    return resolveLocalModel(overrides, config.model.local, this.reasoningOf(config.model));
  }

  async snapshot(): Promise<ModelSettingsSnapshot> {
    const config = await this.load();
    const reasoning = this.reasoningOf(config.model);
    return {
      source: config.model.source,
      local: config.model.local,
      ...(reasoning === undefined ? {} : { reasoning }),
      configured: isConfigured(config),
    };
  }

  async addLocal(input: LocalModelInput): Promise<ConversationModelConfig> {
    // 与桌面保存共用 mergeLocalModel：同端点缺省 answerModel 时保留，换端点时丢弃；
    // 缺省 providerId 按端点反查，显式 providerId 不会被改写。
    const patch = selectLocalModel(input);
    const model = await this.store.update((current) => {
      const base = current ?? defaultClientConfig();
      const local = mergeLocalModel(base.model.local, patch);
      return { ...base, model: activateLocalModel(base.model, "local", local) };
    });
    return this.resolveStored(model.model);
  }

  async switchChatModel(chatModel: string): Promise<ConversationModelConfig> {
    const config = await this.load();
    if (!isConfigured(config)) throw new Error("尚未配置本地模型，请先运行 `answra config set`。");
    const local = normalizeLocalModel({
      // 只换模型不换端点：保留当前厂商，不要按端点重新推断。
      ...(config.model.local.providerId === undefined
        ? {}
        : { providerId: config.model.local.providerId }),
      baseUrl: config.model.local.baseUrl,
      chatModel: selectChatModel(chatModel),
      ...(config.model.local.answerModel ? { answerModel: config.model.local.answerModel } : {}),
    });
    const model = await this.writeModel("local", local);
    return this.resolveStored(model);
  }

  async setReasoning(level: ReasoningLevel | undefined): Promise<ConversationModelConfig> {
    const config = await this.load();
    if (!isConfigured(config)) throw new Error("尚未配置本地模型，请先运行 `answra config set`。");
    const providerId = reasoningProviderId(config.model.local);
    const next = reasoningForProvider(providerId, level);
    if (level !== undefined && next === undefined) {
      throw new Error(
        `当前厂商不支持推理强度 ${level}；可选：${reasoningOptions(providerId)
          .map((option) => option.level)
          .join(" / ")}。`,
      );
    }
    const updated = await this.store.update((current) => {
      const base = current ?? defaultClientConfig();
      // 键按磁盘最新的当前模型计算：CLI/桌面可能刚切过模型。
      const reasoning = withModelReasoning(
        base.model.reasoning,
        localModelReasoningKey(base.model.local, base.model.local.chatModel),
        next,
      );
      const { reasoning: _previous, ...rest } = base.model;
      return {
        ...base,
        model: { ...rest, ...(reasoning === undefined ? {} : { reasoning }) },
      };
    });
    return this.resolveStored(updated.model);
  }

  async clearLocal(): Promise<void> {
    // 「清除」连同已保存列表一起清掉；只切回云端保留配置是另一件事。
    await this.store.update((current) => ({
      ...(current ?? defaultClientConfig()),
      model: defaultClientConfig().model,
    }));
  }

  async savedModels(): Promise<SavedModelList> {
    const config = await this.load();
    return toSavedModelList(config.model);
  }

  async activateSaved(target: SavedModelTarget): Promise<ConversationModelConfig> {
    const config = await this.load();
    const entry = findSavedLocalModel(config.model.saved ?? [], target);
    if (entry === undefined) throw new Error(SAVED_MODEL_NOT_FOUND);
    const model = await this.writeModel("local", entry);
    return this.resolveStored(model);
  }

  /**
   * 只替换 `model` 段：桌面与 CLI 共用同一个 config.json，整份覆盖会把
   * 桌面的 tts / asr 一起抹掉。换端点时旧配置由 `activateLocalModel`
   * 保留到 `saved`，桌面列表里仍能切回来。
   *
   * 推理强度按模型存：切条目只换当前模型，其它模型的值不动。
   */
  private async writeModel(
    source: ClientConfig["model"]["source"],
    local: LocalModelConfig,
  ): Promise<ClientModelConfig> {
    const config = await this.store.update((current) => {
      const base = current ?? defaultClientConfig();
      return { ...base, model: activateLocalModel(base.model, source, local) };
    });
    return config.model;
  }

  /** 读取某个模型条目的当前 chat 模型档位；未设置或旧数据无效时为 `undefined`。 */
  private reasoningOf(model: ClientModelConfig): ReasoningLevel | undefined {
    return modelReasoning(model.reasoning, model.local, model.local.chatModel);
  }

  private resolveStored(model: ClientModelConfig): ConversationModelConfig {
    return resolveLocalModel([], model.local, this.reasoningOf(model));
  }

  private async load(): Promise<ClientConfig> {
    return (await this.store.read()) ?? defaultClientConfig();
  }
}

function isConfigured(config: ClientConfig): boolean {
  return Boolean(config.model.local.baseUrl && config.model.local.chatModel);
}

function toSavedModelList(model: ClientModelConfig): SavedModelList {
  const current = isEmptyLocalModel(model.local) ? undefined : savedModelSummary(model.local);
  return {
    ...(current === undefined ? {} : { current }),
    saved: (model.saved ?? []).map(savedModelSummary),
  };
}
