/** CLI 模型设置应用服务：实现 ModelSettings 端口，只组合共享纯函数与文件端口。 */
import {
  activateLocalModel,
  type ClientConfig,
  type ClientModelConfig,
  defaultClientConfig,
  findSavedLocalModel,
  isEmptyLocalModel,
  type LocalModelConfig,
  normalizeLocalModel,
} from "@answra/config";
import {
  type ConversationModelConfig,
  inferChatProviderId,
  normalizeChatProviderId,
  type SavedModelSummary,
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
import { selectChatModel, selectLocalModel } from "./selection";

export class ModelSettingsService implements ModelSettings {
  constructor(private readonly store: ModelSettingsStore) {}

  async resolve(overrides: readonly ModelOverrides[]): Promise<ConversationModelConfig> {
    const config = await this.load();
    return resolveLocalModel(overrides, config.model.local);
  }

  async snapshot(): Promise<ModelSettingsSnapshot> {
    const config = await this.load();
    return {
      source: config.model.source,
      local: config.model.local,
      configured: isConfigured(config),
    };
  }

  async addLocal(input: LocalModelInput): Promise<ConversationModelConfig> {
    const local = selectLocalModel(input);
    await this.writeModel("local", local);
    return resolveLocalModel([], local);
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
    await this.writeModel("local", local);
    return resolveLocalModel([], local);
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
    if (entry === undefined) throw new Error("未找到该模型配置，请重新填写并保存");
    await this.writeModel("local", entry);
    return resolveLocalModel([], entry);
  }

  /**
   * 只替换 `model` 段：桌面与 CLI 共用同一个 config.json，整份覆盖会把
   * 桌面的 tts / asr / answer 一起抹掉。换端点时旧配置由 `activateLocalModel`
   * 保留到 `saved`，桌面列表里仍能切回来。
   */
  private async writeModel(
    source: ClientConfig["model"]["source"],
    local: LocalModelConfig,
  ): Promise<void> {
    await this.store.update((current) => {
      const base = current ?? defaultClientConfig();
      return { ...base, model: activateLocalModel(base.model, source, local) };
    });
  }

  private async load(): Promise<ClientConfig> {
    return (await this.store.read()) ?? defaultClientConfig();
  }
}

function isConfigured(config: ClientConfig): boolean {
  return Boolean(config.model.local.baseUrl && config.model.local.chatModel);
}

function toSavedModelList(model: ClientModelConfig): SavedModelList {
  const current = isEmptyLocalModel(model.local) ? undefined : toSavedModelSummary(model.local);
  return {
    ...(current === undefined ? {} : { current }),
    saved: (model.saved ?? []).map(toSavedModelSummary),
  };
}

function toSavedModelSummary(local: LocalModelConfig): SavedModelSummary {
  return {
    providerId: normalizeChatProviderId(local.providerId ?? inferChatProviderId(local.baseUrl)),
    baseUrl: local.baseUrl,
    model: local.chatModel,
  };
}
