/** 桌面与 CLI 共用的本地模型字段归一化与合并；纯函数，不读写文件、不解析 argv。 */
import {
  CUSTOM_CHAT_PROVIDER_ID,
  inferChatProviderId,
  normalizeChatProviderId,
  normalizeModelEndpoint,
} from "@answra/shared";
import type { LocalModelConfig } from "./contracts";

export interface LocalModelPatch {
  readonly providerId?: string;
  readonly baseUrl: string;
  readonly chatModel: string;
  readonly answerModel?: string;
}

/**
 * 显式给出的 providerId（含 `custom`）原样保留：用户选了「自定义」但端点恰好
 * 是某家官方地址时，丢掉这个字段会让重新读盘时按端点反查成那家，Key 就找错
 * account。缺省时才按端点反查，推断结果为自定义则视为「没有厂商信息」。
 */
function providerField(providerId: string | undefined, baseUrl: string): { providerId?: string } {
  if (providerId !== undefined) return { providerId: normalizeChatProviderId(providerId) };
  const inferred = inferredProviderId(baseUrl);
  return inferred === undefined ? {} : { providerId: inferred };
}

/** 端点反查厂商；目录外返回 undefined，表示「不写厂商字段」。 */
function inferredProviderId(baseUrl: string): string | undefined {
  const inferred = inferChatProviderId(baseUrl);
  return inferred === CUSTOM_CHAT_PROVIDER_ID ? undefined : inferred;
}

/** 去空白与尾部斜杠；空 answerModel 视为未设置。 */
export function normalizeLocalModel(local: LocalModelConfig): LocalModelConfig {
  const baseUrl = normalizeModelEndpoint(local.baseUrl);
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
 * 合并一次保存：patch 同时给出 baseUrl/chatModel 时替换端点，否则保留当前端点。
 *
 * `answerModel` 属于端点：端点变化且调用方没有显式给出时丢弃，避免把上一家的
 * 答题模型带到新厂商；同一端点内缺省时保留。切回云端（两个字段都空）不算换端点。
 *
 * 端点变化时重新反查厂商：CLI 只提交 baseUrl，若沿用上一家的 providerId，
 * Key 会写到上一家的 account，换到别家后必然 401。
 */
export function mergeLocalModel(
  current: LocalModelConfig,
  patch: LocalModelPatch,
): LocalModelConfig {
  const baseUrl = normalizeModelEndpoint(patch.baseUrl);
  const chatModel = patch.chatModel.trim();
  const next =
    baseUrl || chatModel
      ? { baseUrl, chatModel }
      : { baseUrl: current.baseUrl, chatModel: current.chatModel };
  const endpointChanged = next.baseUrl !== current.baseUrl;
  const answerModel =
    patch.answerModel !== undefined
      ? patch.answerModel.trim()
      : endpointChanged
        ? ""
        : current.answerModel;
  // 端点变化且调用方没指定厂商时按新端点反查；反查为自定义则保持不写字段。
  const providerId =
    patch.providerId !== undefined
      ? patch.providerId
      : endpointChanged
        ? inferredProviderId(next.baseUrl)
        : current.providerId;
  return normalizeLocalModel({
    ...(providerId === undefined ? {} : { providerId }),
    ...next,
    ...(answerModel ? { answerModel } : {}),
  });
}
