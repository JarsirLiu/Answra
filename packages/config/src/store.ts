/** 共享配置的 JSON 读写：边界校验一次，写入原子替换，永不写 secret。 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  CUSTOM_CHAT_PROVIDER_ID,
  inferChatProviderId,
  normalizeChatProviderId,
  normalizeReasoningLevel,
  type ReasoningLevel,
} from "@answra/shared";
import { parseClientAsrConfig } from "./asr";
import { normalizeBaseUrl } from "./baseUrl";
import {
  CLIENT_CONFIG_VERSION,
  type ClientAnswerConfig,
  type ClientConfig,
  type ClientModelConfig,
  type LocalModelConfig,
} from "./contracts";
import { isEmptyLocalModel, localModelIdentity, localModelReasoningKey } from "./modelPresets";
import { readProviderOptions } from "./providerOptions";
import { parseClientTtsConfig } from "./tts";

export { normalizeBaseUrl } from "./baseUrl";

const CONFIG_FILE_MODE = 0o600;
const CONFIG_DIR_MODE = 0o700;

export async function readClientConfig(filePath: string): Promise<ClientConfig | null> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`共享配置不是合法 JSON：${filePath}`, { cause: error });
  }
  return parseClientConfig(parsed);
}

export async function writeClientConfig(filePath: string, config: ClientConfig): Promise<void> {
  const normalized = parseClientConfig(config);
  const dir = path.dirname(filePath);
  const tempPath = path.join(dir, `.${path.basename(filePath)}.${randomUUID()}.tmp`);
  await mkdir(dir, { recursive: true, mode: CONFIG_DIR_MODE });
  try {
    await writeFile(tempPath, `${JSON.stringify(normalized, null, 2)}\n`, {
      encoding: "utf8",
      mode: CONFIG_FILE_MODE,
    });
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export function parseClientConfig(input: unknown): ClientConfig {
  if (!isRecord(input)) throw new Error("共享配置必须是对象。");
  if (input.version !== CLIENT_CONFIG_VERSION) {
    throw new Error(`不支持的共享配置版本：${String(input.version)}。`);
  }
  if (!isRecord(input.model)) throw new Error("共享配置缺少 model。");
  // 推理强度按模型存；旧版 `answer.reasoning` 不再迁移（答题固定 low）。
  const model = parseClientModel(input.model);
  const answer = parseAnswerConfig(input.answer);
  const tts = parseClientTtsConfig(input.tts);
  const asr = parseClientAsrConfig(input.asr);
  return {
    version: CLIENT_CONFIG_VERSION,
    model,
    ...(answer === undefined ? {} : { answer }),
    ...(tts === undefined ? {} : { tts }),
    ...(asr === undefined ? {} : { asr }),
  };
}

function parseClientModel(input: Record<string, unknown>): ClientModelConfig {
  const source = input.source === "local" ? "local" : "cloud";
  if (!isRecord(input.local)) throw new Error("共享配置缺少 model.local。");
  const local = parseLocalModel(input.local);
  const saved = parseSavedLocalModels(input.saved, local);
  const reasoning = parseModelReasoning(input.reasoning, local);
  return {
    source,
    local,
    ...(saved.length === 0 ? {} : { saved }),
    ...(reasoning === undefined ? {} : { reasoning }),
  };
}

/**
 * 推理强度是按模型存的映射：键为条目身份 + 模型 ID。
 * 旧版是全局标量，读时迁移到当前 chat 模型；答题固定 `low`，不参与迁移。
 */
function parseModelReasoning(
  value: unknown,
  local: LocalModelConfig,
): Readonly<Record<string, ReasoningLevel>> | undefined {
  if (typeof value === "string") {
    const level = normalizeReasoningLevel(value);
    // 没有当前模型时旧标量无处安放：不要留下 `provider/` 这种空模型键。
    if (level === undefined || local.chatModel.trim() === "") return undefined;
    return { [localModelReasoningKey(local, local.chatModel)]: level };
  }
  if (!isRecord(value)) return undefined;
  const entries = Object.entries(value).flatMap(([key, raw]): Array<[string, ReasoningLevel]> => {
    const level = normalizeReasoningLevel(raw);
    const trimmed = key.trim();
    return trimmed === "" || level === undefined ? [] : [[trimmed, level]];
  });
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

/**
 * `model.saved` 是可选列表：丢掉空条目、与当前生效项同身份的条目与重复项，
 * 不因为一条坏数据拒绝整份配置。非数组属于结构性错误，直接报错。
 */
function parseSavedLocalModels(
  value: unknown,
  local: LocalModelConfig,
): readonly LocalModelConfig[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("model.saved 必须是数组。");
  const activeIdentity = localModelIdentity(local);
  const seen = new Set<string>();
  const result: LocalModelConfig[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) throw new Error("model.saved 的条目必须是对象。");
    const parsed = parseLocalModel(entry);
    if (isEmptyLocalModel(parsed)) continue;
    const identity = localModelIdentity(parsed);
    if (identity === activeIdentity || seen.has(identity)) continue;
    seen.add(identity);
    result.push(parsed);
  }
  return result;
}

function parseAnswerConfig(value: unknown): ClientAnswerConfig | undefined {
  if (!isRecord(value)) return undefined;
  const providerOptions = readProviderOptions(value.providerOptions);
  return providerOptions === undefined ? undefined : { providerOptions };
}

function parseLocalModel(input: Record<string, unknown>): LocalModelConfig {
  const rawBaseUrl = readText(input.baseUrl, "model.local.baseUrl");
  const chatModel = readText(input.chatModel, "model.local.chatModel");
  const answerModel = readText(input.answerModel, "model.local.answerModel");
  // 旧配置与 CLI 写入都不带 providerId：按端点认厂商。显式给值（含 custom）
  // 则以文件为准——否则用户选的自定义端点会被反查成同名厂商，Key 落到错 account。
  const explicitProviderId = input.providerId !== undefined;
  const providerId = explicitProviderId
    ? normalizeChatProviderId(readText(input.providerId, "model.local.providerId"))
    : inferChatProviderId(rawBaseUrl);
  const keepProviderId = explicitProviderId || providerId !== CUSTOM_CHAT_PROVIDER_ID;
  if ((rawBaseUrl === "") !== (chatModel === "")) {
    throw new Error("model.local.baseUrl 与 model.local.chatModel 必须同时设置或同时留空。");
  }
  const baseUrl = rawBaseUrl === "" ? "" : normalizeBaseUrl(rawBaseUrl);
  return {
    ...(keepProviderId ? { providerId } : {}),
    baseUrl,
    chatModel,
    ...(answerModel === "" ? {} : { answerModel }),
  };
}

function readText(value: unknown, field: string): string {
  if (value === undefined) return "";
  if (typeof value !== "string") throw new Error(`${field} 必须是字符串。`);
  return value.trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === "ENOENT"
  );
}
