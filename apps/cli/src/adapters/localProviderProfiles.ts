/**
 * 本地模型端点的 provider 适配：把已知供应商要求转换为端点字段。
 * 匹配规则来自 `@answra/shared`，这里只提供 CLI 自己的 User-Agent。
 */
import { type ConversationModelConfig, withChatProviderProfile } from "@answra/shared";
import type { ModelSettings } from "../model/ports";
import { CLI_VERSION } from "../version";

const CLI_USER_AGENT = `answra-cli/${CLI_VERSION}`;

export function withLocalProviderProfiles(settings: ModelSettings): ModelSettings {
  return {
    resolve: async (overrides) => applyProfiles(await settings.resolve(overrides)),
    addLocal: async (input) => applyProfiles(await settings.addLocal(input)),
    switchChatModel: async (chatModel) => applyProfiles(await settings.switchChatModel(chatModel)),
    setReasoning: async (level) => applyProfiles(await settings.setReasoning(level)),
    snapshot: () => settings.snapshot(),
    clearLocal: () => settings.clearLocal(),
    savedModels: () => settings.savedModels(),
    activateSaved: async (target) => applyProfiles(await settings.activateSaved(target)),
  };
}

function applyProfiles(config: ConversationModelConfig): ConversationModelConfig {
  return {
    chat: withChatProviderProfile(config.chat, { userAgent: CLI_USER_AGENT }),
    answer: withChatProviderProfile(config.answer, { userAgent: CLI_USER_AGENT }),
  };
}
