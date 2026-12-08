/** 用 host 的模型设置驱动现有 TUI `/model`，不在 controller 本地读写配置。 */
import type { LocalModelConfig } from "@answra/config";
import type { HostModelSettingsPort } from "@answra/remote";
import type { ConversationModelConfig, ReasoningLevel, SavedModelTarget } from "@answra/shared";
import type { RemoteModelSettingsView } from "@answra/shared/schema";
import type {
  LocalModelInput,
  ModelOverrides,
  ModelSettings,
  ModelSettingsSnapshot,
  SavedModelList,
} from "../../model/ports";

export function createRemoteModelSettings(settings: HostModelSettingsPort): ModelSettings {
  return {
    async resolve(_overrides: readonly ModelOverrides[]) {
      return toConversationModelConfig(await settings.snapshot());
    },
    async snapshot() {
      return toSnapshot(await settings.snapshot());
    },
    async addLocal(input: LocalModelInput) {
      return toConversationModelConfig(await settings.addLocal(input));
    },
    async switchChatModel(chatModel: string) {
      return toConversationModelConfig(await settings.switchChatModel(chatModel));
    },
    async setReasoning(_level: ReasoningLevel | undefined): Promise<ConversationModelConfig> {
      // `/effort` 只在本机目标可用：远程推理强度归 host，当前协议尚未暴露读写。
      throw new Error("远程 host 未暴露推理强度设置，请在 host 本机运行 /effort。");
    },
    async clearLocal() {
      await settings.clearLocal();
    },
    async savedModels(): Promise<SavedModelList> {
      if (settings.saved === undefined) throw savedSwitchingUnsupported();
      return settings.saved();
    },
    async activateSaved(target: SavedModelTarget) {
      if (settings.activateSaved === undefined) throw savedSwitchingUnsupported();
      return toConversationModelConfig(await settings.activateSaved(target));
    },
  };
}

function toSnapshot(view: RemoteModelSettingsView): ModelSettingsSnapshot {
  return {
    source: view.source,
    local: toLocalModel(view),
    configured: view.configured,
  };
}

function toLocalModel(view: RemoteModelSettingsView): LocalModelConfig {
  return {
    baseUrl: view.baseUrl,
    chatModel: view.chatModel,
    ...(view.answerModel === undefined ? {} : { answerModel: view.answerModel }),
  };
}

function toConversationModelConfig(view: RemoteModelSettingsView): ConversationModelConfig {
  const auth = view.source;
  return {
    chat: {
      baseUrl: view.baseUrl,
      model: view.chatModel,
      auth,
    },
    answer: {
      baseUrl: view.baseUrl,
      model: view.answerModel ?? view.chatModel,
      auth,
    },
  };
}

function savedSwitchingUnsupported(): Error {
  return new Error("当前远程 host 版本不支持厂商切换，请升级 host。");
}
