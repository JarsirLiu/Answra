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
  normalizeModelEndpoint,
  type ReasoningLevel,
  type SavedModelSummary,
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
export function localModelIdentity(
  local: Pick<LocalModelConfig, "providerId" | "baseUrl">,
): string {
  const providerId = local.providerId ?? inferChatProviderId(local.baseUrl);
  if (providerId === CUSTOM_CHAT_PROVIDER_ID) return providerId;
  return `${providerId}\u0000${local.baseUrl}`;
}

/** 推理强度的存储键：厂商 id + 模型 ID；同一厂商下不同模型各记一份。 */
export function reasoningKey(providerId: string, model: string): string {
  return `${normalizeChatProviderId(providerId)}/${model.trim()}`;
}

/**
 * 已保存条目的渲染摘要：身份规则与 Key 的 account 一致。
 *
 * 桌面与 CLI 都用这一份映射，避免一端把目录外端点显示成别的厂商，
 * 切过去却读到 `custom` 的 Key。
 */
export function savedModelSummary(local: LocalModelConfig): SavedModelSummary {
  return {
    providerId: normalizeChatProviderId(local.providerId ?? inferChatProviderId(local.baseUrl)),
    baseUrl: local.baseUrl,
    model: local.chatModel,
  };
}

/** 从模型条目推导存储键：显式 providerId 优先，否则按端点反查（与 Key 的判定一致）。 */
export function localModelReasoningKey(
  local: Pick<LocalModelConfig, "providerId" | "baseUrl">,
  model: string,
): string {
  return reasoningKey(local.providerId ?? inferChatProviderId(local.baseUrl), model);
}

/** 读取某个模型的推理强度；没有记录时返回 `undefined`。 */
export function modelReasoning(
  reasoning: Readonly<Record<string, ReasoningLevel>> | undefined,
  local: Pick<LocalModelConfig, "providerId" | "baseUrl">,
  model: string,
): ReasoningLevel | undefined {
  return reasoning?.[localModelReasoningKey(local, model)];
}

/**
 * 写入某个模型的推理强度：`level` 为 `undefined` 时删除该键；
 * 结果为空时返回 `undefined`，不保留空对象。
 */
export function withModelReasoning(
  reasoning: Readonly<Record<string, ReasoningLevel>> | undefined,
  key: string,
  level: ReasoningLevel | undefined,
): Readonly<Record<string, ReasoningLevel>> | undefined {
  const next = { ...reasoning };
  if (level === undefined) delete next[key];
  else next[key] = level;
  return Object.keys(next).length === 0 ? undefined : next;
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
    // 推理强度按模型身份存：切 current/saved 不影响其它模型的值，写入方只改当前模型键。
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
  const baseUrl = normalizeModelEndpoint(target.baseUrl);
  const identity = localModelIdentity({
    providerId: normalizeChatProviderId(target.providerId),
    baseUrl,
  });
  return saved
    .map(normalizeLocalModel)
    .find((item) => localModelIdentity(item) === identity && item.baseUrl === baseUrl);
}
