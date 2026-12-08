/**
 * 多厂商模型配置的身份与切换：纯函数，不读写文件、不读凭据。
 *
 * `local` 是当前生效的配置，`saved` 是其它已保存的配置。目录厂商的身份由
 * `providerId + baseUrl` 决定；`custom` 只有 `custom` 一个身份（见下）。
 */
import {
  CUSTOM_CHAT_PROVIDER_ID,
  inferChatProviderId,
  type ModelSource,
  normalizeChatProviderId,
  type SavedModelTarget,
} from "@answra/shared";
import type { ClientModelConfig, LocalModelConfig } from "./contracts";
import { normalizeLocalModel } from "./localModel";

/**
 * 条目身份：目录厂商用 `providerId + baseUrl`，`custom` 只有 `custom` 一个身份。
 *
 * 自定义端点共用 `model-api-key:custom` 一把 Key，存两条只会「切过去用错 Key」，
 * 因此按厂商收敛成一条：保存新端点即替换旧条目，和「要改就再改这个供应商」一致。
 */
export function localModelIdentity(local: LocalModelConfig): string {
  const providerId = local.providerId ?? inferChatProviderId(local.baseUrl);
  if (providerId === CUSTOM_CHAT_PROVIDER_ID) return providerId;
  return `${providerId}\u0000${local.baseUrl}`;
}

/** 空配置（从未填过或已清空）不进已保存列表。 */
export function isEmptyLocalModel(local: LocalModelConfig): boolean {
  return local.baseUrl === "" && local.chatModel === "";
}

/**
 * 应用一份本地模型配置：`next` 成为当前生效项，旧的当前项按身份并入 `saved`。
 *
 * - 身份不变（只改模型 ID）时原地更新，不产生重复条目；
 * - 切到已保存的条目时该条目从 `saved` 移除，避免同一配置存两处；
 * - 空配置不写入 `saved`。
 */
export function activateLocalModel(
  model: ClientModelConfig,
  source: ModelSource,
  next: LocalModelConfig,
): ClientModelConfig {
  const target = normalizeLocalModel(next);
  const targetIdentity = localModelIdentity(target);
  const current = normalizeLocalModel(model.local);

  const saved = dedupeByIdentity(
    (model.saved ?? []).map(normalizeLocalModel).filter((item) => !isEmptyLocalModel(item)),
  ).filter((item) => localModelIdentity(item) !== targetIdentity);

  const keepCurrent = !isEmptyLocalModel(current) && localModelIdentity(current) !== targetIdentity;
  const nextSaved = keepCurrent ? dedupeByIdentity([current, ...saved]) : saved;

  return {
    source,
    local: target,
    ...(nextSaved.length === 0 ? {} : { saved: nextSaved }),
    // 推理强度是全局设置，不跟随 current/saved 条目移动；换厂商由写入方按新 provider 归一。
    ...(model.reasoning === undefined ? {} : { reasoning: model.reasoning }),
  };
}

/** 按身份去重，保留先出现的一项（新条目在前）。 */
export function dedupeByIdentity(items: readonly LocalModelConfig[]): LocalModelConfig[] {
  const seen = new Set<string>();
  const result: LocalModelConfig[] = [];
  for (const item of items) {
    const identity = localModelIdentity(item);
    if (seen.has(identity)) continue;
    seen.add(identity);
    result.push(item);
  }
  return result;
}

/**
 * 在已保存列表里按「厂商 + 端点」找目标条目；找不到返回 `undefined`。
 *
 * 目录厂商用 `providerId + baseUrl` 区分，自定义端点只有 `custom` 一个身份，
 * 因此还要比对端点，避免把另一条自定义配置当成目标。
 */
export function findSavedLocalModel(
  saved: readonly LocalModelConfig[],
  target: SavedModelTarget,
): LocalModelConfig | undefined {
  const baseUrl = target.baseUrl.trim().replace(/\/+$/, "");
  const identity = localModelIdentity({
    providerId: normalizeChatProviderId(target.providerId),
    baseUrl,
    chatModel: "",
  });
  return saved
    .map(normalizeLocalModel)
    .find((item) => localModelIdentity(item) === identity && item.baseUrl === baseUrl);
}
