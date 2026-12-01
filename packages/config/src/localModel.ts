/** 桌面与 CLI 共用的本地模型字段归一化与合并；纯函数，不读写文件、不解析 argv。 */
import {
  CUSTOM_CHAT_PROVIDER_ID,
  inferChatProviderId,
  normalizeChatProviderId,
} from "@answra/shared";
import type { LocalModelConfig } from "./contracts";

export interface LocalModelPatch {
  readonly providerId?: string;
  readonly baseUrl: string;
  readonly chatModel: string;
  readonly answerModel?: string;
}

/**
 * 缺省 providerId 表示调用方没有指定厂商（CLI 或旧配置）：按端点反查目录 id，
 * 目录外即自定义。显式给值（含 `custom`）时以调用方为准，不再推断。
 */
function providerField(providerId: string | undefined, baseUrl: string): { providerId?: string } {
  const normalized =
    providerId === undefined ? inferChatProviderId(baseUrl) : normalizeChatProviderId(providerId);
  return normalized === CUSTOM_CHAT_PROVIDER_ID ? {} : { providerId: normalized };
}

/** 去空白与尾部斜杠；空 answerModel 视为未设置。 */
export function normalizeLocalModel(local: LocalModelConfig): LocalModelConfig {
  const baseUrl = local.baseUrl.trim().replace(/\/+$/, "");
  const chatModel = local.chatModel.trim();
  const answerModel = local.answerModel?.trim() ?? "";
  return {
    ...providerField(local.providerId, baseUrl),
    baseUrl,
    chatModel,
    ...(answerModel === "" ? {} : { answerModel }),
  };
}

/**
 * 合并一次保存：patch 同时给出 baseUrl/chatModel 时替换端点，否则保留当前端点；
 * answerModel 缺省时保留当前值。与桌面端“切回云端仍保留本地端点”的行为一致。
 *
 * 端点变化时重新反查厂商：CLI 只提交 baseUrl，若沿用上一家的 providerId，
 * Key 会写到上一家的 account，换到别家后必然 401。
 */
export function mergeLocalModel(
  current: LocalModelConfig,
  patch: LocalModelPatch,
): LocalModelConfig {
  const baseUrl = patch.baseUrl.trim().replace(/\/+$/, "");
  const chatModel = patch.chatModel.trim();
  const answerModel = patch.answerModel?.trim() ?? current.answerModel;
  const next =
    baseUrl || chatModel
      ? { baseUrl, chatModel }
      : { baseUrl: current.baseUrl, chatModel: current.chatModel };
  const endpointChanged = next.baseUrl !== current.baseUrl;
  const providerId =
    patch.providerId ?? (endpointChanged ? inferChatProviderId(next.baseUrl) : current.providerId);
  return normalizeLocalModel({
    ...(providerId === undefined ? {} : { providerId }),
    ...next,
    ...(answerModel ? { answerModel } : {}),
  });
}
