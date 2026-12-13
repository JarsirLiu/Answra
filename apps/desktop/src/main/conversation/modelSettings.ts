import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import {
  activateLocalModel,
  CLIENT_CONFIG_VERSION,
  type ClientAnswerConfig,
  type ClientConfig,
  defaultClientConfig,
  findSavedLocalModel,
  localModelReasoningKey,
  mergeLocalModel,
  modelReasoning,
  parseClientConfig,
  readClientConfig,
  savedModelSummary,
  updateClientConfig,
  withModelReasoning,
  writeClientConfig,
} from "@answra/config";
import {
  createSystemModelCredentialStore,
  MODEL_CREDENTIAL_ACCOUNT,
  type ModelCredentialStore,
  modelCredentialAccount,
} from "@answra/credentials";
import {
  chatProviderAccountId,
  inferChatProviderId,
  type ModelSettings,
  type ModelSettingsView,
  type ModelSource,
  normalizeChatProviderId,
  normalizeReasoningLevel,
  type ReasoningLevel,
  reasoningForProvider,
  SAVED_MODEL_NOT_FOUND,
  type SavedModelSummary,
  type SavedModelTarget,
} from "@answra/shared";
import { decryptLegacyApiKey, ModelSecretStore } from "./modelSecret";

/**
 * 模型来源设置：非 secret 字段写共享 `Answra/config.json`，API Key 写 OS keychain。
 *
 * Key 按 provider 隔离（`model-api-key:<providerId>`），换厂商不会沿用上一家的 Key。
 * 旧版单一 account 与 `userData/conversation-model-key.json` 只在启动时迁移一次。
 */

export const MODEL_SETTINGS_FILE = "conversation-model.json";
export const MODEL_SECRET_FILE = "conversation-model-key.json";

/** 内存里的合并视图：共享配置；API Key 不进入这个结构。 */
export interface StoredModelSettings {
  source: ModelSource;
  providerId?: string;
  baseUrl: string;
  model: string;
  answerModel?: string;
  /** 当前 chat 模型的推理强度；其它模型的值在共享配置里各存一份。 */
  reasoning?: ReasoningLevel;
  /** 截图答题的厂商扩展参数；只从共享配置读取，不经渲染层提交。 */
  answerProviderOptions?: Readonly<Record<string, unknown>>;
  /** 其它已保存的配置；不含当前生效这份，空列表时省略。 */
  saved?: readonly SavedModelSummary[];
}

interface LegacyStoredModelSettings extends StoredModelSettings {
  encryptedKey?: string;
}

export interface ModelSettingsStorePaths {
  readonly configPath: string;
  readonly legacyPath: string;
  /** 旧版 safeStorage 密文路径；迁移完成后删除。 */
  readonly secretPath: string;
}

export interface ModelSettingsStoreOptions {
  /** 测试注入；缺省使用系统 keychain 的 `model-api-key:<providerId>` account。 */
  readonly createCredential?: (providerId: string) => ModelCredentialStore;
  /** 旧版单一 Key 的 account；只在首次加载时读取并复制到当前 provider。 */
  readonly legacyCredential?: ModelCredentialStore;
  readonly log?: (message: string, error?: unknown) => void;
}

export function defaultModelSettings(): StoredModelSettings {
  return { source: "cloud", baseUrl: "", model: "" };
}

/**
 * 校验切换目标：只接受厂商 id 与端点，Key 由 account 决定，不从渲染层提交。
 *
 * 端点只去空白；尾部斜杠等身份归一由 `findSavedLocalModel` 统一处理。
 */
export function validateSavedTarget(input: unknown): SavedModelTarget {
  if (typeof input !== "object" || input === null) throw new Error("模型配置无效");
  const record = input as Record<string, unknown>;
  const providerId = typeof record.providerId === "string" ? record.providerId.trim() : "";
  if (!providerId) throw new Error("模型配置缺少厂商");
  const baseUrl = typeof record.baseUrl === "string" ? record.baseUrl.trim() : "";
  if (!baseUrl) throw new Error("模型配置缺少端点");
  return { providerId: normalizeChatProviderId(providerId), baseUrl };
}

/** 校验并归一化渲染层提交的设置；不合法直接抛错，由 IPC 层转成用户可见文案。 */
export function validateModelSettings(input: unknown): ModelSettings {
  if (typeof input !== "object" || input === null) throw new Error("模型设置无效");
  const record = input as Record<string, unknown>;
  const source: ModelSource =
    record.source === "local" || record.source === "cloud" ? record.source : "cloud";
  // 只归一化「调用方确实给了 id」的情况；缺省保持缺省，交给下层按端点反查。
  const providerId =
    record.providerId === undefined ? undefined : normalizeChatProviderId(record.providerId);
  const baseUrl = typeof record.baseUrl === "string" ? record.baseUrl.trim() : "";
  const model = typeof record.model === "string" ? record.model.trim() : "";
  const answerModelRaw =
    typeof record.answerModel === "string" ? record.answerModel.trim() : undefined;
  const reasoning = normalizeReasoningLevel(record.reasoning);
  const apiKeyRaw = typeof record.apiKey === "string" ? record.apiKey.trim() : undefined;
  if (source === "local") {
    if (!baseUrl) throw new Error("请填写本地模型地址");
    if (!/^https?:\/\//i.test(baseUrl)) throw new Error("本地模型地址需以 http(s):// 开头");
    if (baseUrl.includes("@")) throw new Error("本地模型地址不能包含账号密码");
    if (!model) throw new Error("请填写模型 ID");
  }
  return {
    source,
    // 显式 `custom` 也要保留：省略会让下层按端点反查，把用户选的自定义端点
    // 认成同名厂商，Key 就落到厂商 account 而不是 custom。
    ...(providerId === undefined ? {} : { providerId }),
    baseUrl,
    model,
    answerModel: answerModelRaw ? answerModelRaw : undefined,
    ...(reasoning === undefined ? {} : { reasoning }),
    apiKey: apiKeyRaw ? apiKeyRaw : undefined,
  };
}

/** 渲染层摘要：full 打包版强制云端；开发态与 answer 打包版保留本地来源。 */
export function toView(settings: StoredModelSettings, localAvailable: boolean): ModelSettingsView {
  const source: ModelSource = localAvailable && settings.source === "local" ? "local" : "cloud";
  return {
    source,
    localAvailable,
    providerId: chatProviderAccountId(settings.providerId ?? ""),
    baseUrl: settings.baseUrl,
    model: settings.model,
    answerModel: settings.answerModel ?? "",
    ...(settings.reasoning === undefined ? {} : { reasoning: settings.reasoning }),
    configured: Boolean(settings.baseUrl && settings.model),
    saved: [...(settings.saved ?? [])],
  };
}

export class ModelSettingsStore {
  private ready?: Promise<void>;
  private readonly legacySecret: ModelSecretStore;
  private readonly credentials = new Map<string, ModelCredentialStore>();
  private readonly legacyCredential: ModelCredentialStore;

  constructor(
    private readonly paths: ModelSettingsStorePaths,
    private readonly options: ModelSettingsStoreOptions = {},
  ) {
    this.legacySecret = new ModelSecretStore(paths.secretPath);
    this.legacyCredential =
      options.legacyCredential ??
      createSystemModelCredentialStore({ account: MODEL_CREDENTIAL_ACCOUNT });
  }

  /**
   * 首次调用时迁移旧版文件与 Key。迁移依赖 app ready 后的 safeStorage 能力，
   * 因此延迟到 init；迁移失败只记录，不把 store 永久卡在 rejected 状态。
   */
  init(): Promise<void> {
    if (!this.ready) this.ready = this.load();
    return this.ready;
  }

  /**
   * 读当前生效的配置。共享文件是唯一事实来源：每次都读盘，不保留权威缓存，
   * 这样 CLI 或远程 host 改完配置后，桌面下一次读取/调用立即一致。
   */
  async snapshot(): Promise<StoredModelSettings> {
    await this.init();
    const config = await readClientConfig(this.paths.configPath);
    return config === null ? defaultModelSettings() : storedSettings(config);
  }

  async save(settings: ModelSettings): Promise<void> {
    await this.init();
    // 缺省 providerId 时按端点反查，和配置写入使用同一身份规则；否则 Key 会落到
    // custom，而重新读盘后的 model.local 属于目录厂商，切回来时找不到凭据。
    const providerId = chatProviderAccountId(
      settings.providerId ?? inferChatProviderId(settings.baseUrl),
    );
    if (settings.source === "local" && settings.apiKey) {
      // Key 按 provider 各留一份：切走再切回来不用重填，也不会有别家的 Key
      // 被误用——读取永远只取当前 providerId 的 account。
      await this.credential(providerId).write(settings.apiKey);
    }
    // 展开磁盘上的配置，只替换 model 段：tts / asr 必须原样保留，answer 只替换
    // 推理档位并保留手工 providerOptions。三个设置域共用同一个文件，
    // 任何一个域都不能重建整份配置。
    // 桌面的 `saved` 列表已不再展示，但旧配置仍由 activateLocalModel 留在 `saved`，
    // 供 CLI / 远程切换；因此合并必须以磁盘上的最新 current 为基准，不能用表单打开时的旧值。
    await updateClientConfig(this.paths.configPath, (current) => {
      const base = current ?? defaultClientConfig();
      const local = mergeLocalModel(base.model.local, {
        providerId: settings.providerId,
        baseUrl: settings.baseUrl,
        chatModel: settings.model,
        ...(settings.answerModel === undefined ? {} : { answerModel: settings.answerModel }),
      });
      const nextModel = activateLocalModel(base.model, settings.source, local);
      // 推理强度按模型存：只改这次保存的模型键，其它模型的值原样保留。
      const reasoningProviderId = normalizeChatProviderId(
        local.providerId ?? inferChatProviderId(local.baseUrl),
      );
      const reasoning = reasoningForProvider(reasoningProviderId, settings.reasoning);
      const reasoningMap = withModelReasoning(
        nextModel.reasoning,
        localModelReasoningKey(local, local.chatModel),
        reasoning,
      );
      const { reasoning: _previousReasoning, ...activatedRest } = nextModel;
      const normalizedModel =
        reasoningMap === undefined ? activatedRest : { ...activatedRest, reasoning: reasoningMap };
      const nextAnswer = answerConfig(base.answer?.providerOptions);
      const { answer: _previousAnswer, ...rest } = base;
      return {
        ...rest,
        model: normalizedModel,
        ...(nextAnswer === undefined ? {} : { answer: nextAnswer }),
      };
    });
  }

  /**
   * 切换回已保存的厂商配置：按身份从磁盘上的 `saved` 查找并激活。
   *
   * 不走 `save`：切换要保留目标条目自己的 `answerModel` 与端点，不能拿表单里的
   * 当前值拼一份新配置，否则「切回 DeepSeek」会把别家的答题模型带过去。
   */
  async activateSaved(target: SavedModelTarget): Promise<void> {
    await this.init();
    // 在锁内查找并激活：目标被 CLI 删掉时直接抛错，不把未变化的配置再写一遍。
    await updateClientConfig(this.paths.configPath, (current) => {
      if (current === null) throw new Error(SAVED_MODEL_NOT_FOUND);
      const entry = findSavedLocalModel(current.model.saved ?? [], target);
      if (entry === undefined) throw new Error(SAVED_MODEL_NOT_FOUND);
      return { ...current, model: activateLocalModel(current.model, "local", entry) };
    });
  }

  async clear(): Promise<void> {
    // 先读最新快照：CLI 可能刚切过厂商，清错 account 会留下孤儿 Key。
    const current = await this.snapshot();
    await this.clearCredential(chatProviderAccountId(current.providerId ?? ""));
    await Promise.all([rm(this.paths.legacyPath, { force: true }), this.legacySecret.remove()]);
    // 有其它设置段时写回默认模型段而不是删文件，否则清除模型会把语音设置一起删掉。
    await updateClientConfig(this.paths.configPath, (latest) => {
      if (latest === null) return null;
      if (latest.tts === undefined && latest.asr === undefined && latest.answer === undefined) {
        return null;
      }
      return { ...latest, model: defaultClientConfig().model };
    });
  }

  /** 仅在渲染层点开明文时调用；读最新快照里当前 provider 的 Key，没有时返回 null。 */
  async revealApiKey(): Promise<string | null> {
    const current = await this.snapshot();
    return this.credential(chatProviderAccountId(current.providerId ?? "")).read();
  }

  private async load(): Promise<void> {
    let shared: ClientConfig | null;
    try {
      shared = await readClientConfig(this.paths.configPath);
    } catch (error) {
      // 损坏的配置不能当作「没有配置」：那会把本地来源静默折回云端。
      // 迁移也跳过，保留现场；后续 snapshot() 会把同一个错误交给调用方。
      this.log("[model-settings] 共享配置无法读取，等待用户修复", error);
      return;
    }
    const legacy = await this.readLegacy();
    const config = await this.migrateLegacyConfig(shared, legacy);
    await this.migrateLegacySecrets(legacy, config);
  }

  private async migrateLegacyConfig(
    shared: ClientConfig | null,
    legacy: LegacyStoredModelSettings | null,
  ): Promise<ClientConfig> {
    if (shared !== null || legacy === null) return shared ?? defaultClientConfig();
    try {
      const config = parseClientConfig(legacyConfig(legacy));
      await writeClientConfig(this.paths.configPath, config);
      return config;
    } catch (error) {
      this.log("[model-settings] 旧配置迁移失败，保留旧文件", error);
      return defaultClientConfig();
    }
  }

  /** 旧 Key 复制到当前 provider 的 account；任一环节失败都保留旧文件以便重试。 */
  private async migrateLegacySecrets(
    legacy: LegacyStoredModelSettings | null,
    config: ClientConfig,
  ): Promise<void> {
    let legacyKey: string | null = null;
    let secretReady = true;
    try {
      legacyKey = await this.readLegacyApiKey(legacy);
    } catch (error) {
      secretReady = false;
      this.log("[model-settings] 旧 API Key 迁移失败，保留旧文件", error);
    }
    if (legacyKey !== null && secretReady) {
      try {
        const providerId = chatProviderAccountId(storedSettings(config).providerId ?? "");
        const target = this.credential(providerId);
        if ((await target.read()) === null) await target.write(legacyKey);
      } catch (error) {
        secretReady = false;
        this.log("[model-settings] 旧 API Key 写入系统凭据库失败，保留旧文件", error);
      }
    }
    if (secretReady) {
      await this.legacySecret.remove().catch((error: unknown) => {
        this.log("[model-settings] 旧密钥文件删除失败", error);
      });
    }
    // 配置文件已在 migrateLegacyConfig 成功迁移；这里只清旧文件本身。
    if (legacy !== null) {
      await rm(this.paths.legacyPath, { force: true }).catch((error: unknown) => {
        this.log("[model-settings] 旧配置文件删除失败", error);
      });
    }
  }

  /** 先读旧 safeStorage 密文文件，再读旧 keychain account。 */
  private async readLegacyApiKey(legacy: LegacyStoredModelSettings | null): Promise<string | null> {
    await this.legacySecret.init();
    const fromSecretFile = await this.legacySecret.reveal();
    if (fromSecretFile !== null) return fromSecretFile;
    const fromKeychain = await this.legacyCredential.read();
    if (fromKeychain !== null) return fromKeychain;
    return legacy?.encryptedKey ? decryptLegacyApiKey(legacy.encryptedKey) : null;
  }

  private async readLegacy(): Promise<LegacyStoredModelSettings | null> {
    let raw: string;
    try {
      raw = await readFile(this.paths.legacyPath, "utf8");
    } catch (error) {
      if (isNotFound(error)) return null;
      this.log("[model-settings] 旧配置无法读取", error);
      return null;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<LegacyStoredModelSettings>;
      return {
        source: parsed.source === "local" ? "local" : "cloud",
        baseUrl: typeof parsed.baseUrl === "string" ? parsed.baseUrl : "",
        model: typeof parsed.model === "string" ? parsed.model : "",
        ...(typeof parsed.answerModel === "string" ? { answerModel: parsed.answerModel } : {}),
        ...(typeof parsed.encryptedKey === "string" ? { encryptedKey: parsed.encryptedKey } : {}),
      };
    } catch (error) {
      this.log("[model-settings] 旧配置文件无法解析", error);
      return null;
    }
  }

  private credential(providerId: string): ModelCredentialStore {
    const cached = this.credentials.get(providerId);
    if (cached !== undefined) return cached;
    const created =
      this.options.createCredential?.(providerId) ??
      createSystemModelCredentialStore({ account: modelCredentialAccount(providerId) });
    this.credentials.set(providerId, created);
    return created;
  }

  private async clearCredential(providerId: string): Promise<void> {
    try {
      await this.credential(providerId).clear();
    } catch (error) {
      this.log("[model-settings] 清理模型 Key 失败", error);
    }
  }

  private log(message: string, error?: unknown): void {
    if (this.options.log !== undefined) this.options.log(message, error);
    else console.warn(message, error);
  }
}

function legacyConfig(settings: StoredModelSettings): ClientConfig {
  return {
    version: CLIENT_CONFIG_VERSION,
    model: {
      source: settings.source,
      local: {
        ...(settings.providerId === undefined ? {} : { providerId: settings.providerId }),
        baseUrl: settings.baseUrl,
        chatModel: settings.model,
        ...(settings.answerModel ? { answerModel: settings.answerModel } : {}),
      },
    },
  };
}

function storedSettings(config: ClientConfig): StoredModelSettings {
  const reasoning = modelReasoning(
    config.model.reasoning,
    config.model.local,
    config.model.local.chatModel,
  );
  const saved = (config.model.saved ?? []).map(savedModelSummary);
  return {
    source: config.model.source,
    ...(config.model.local.providerId === undefined
      ? {}
      : { providerId: config.model.local.providerId }),
    baseUrl: config.model.local.baseUrl,
    model: config.model.local.chatModel,
    ...(config.model.local.answerModel ? { answerModel: config.model.local.answerModel } : {}),
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(saved.length === 0 ? {} : { saved }),
    ...(config.answer?.providerOptions === undefined
      ? {}
      : { answerProviderOptions: config.answer.providerOptions }),
  };
}

/** 保留答题段的手工 providerOptions；没有内容时不保留空对象。 */
function answerConfig(
  providerOptions: Readonly<Record<string, unknown>> | undefined,
): ClientAnswerConfig | undefined {
  return providerOptions === undefined ? undefined : { providerOptions };
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === "ENOENT"
  );
}

export function modelSettingsFilePath(configDir: string): string {
  return path.join(configDir, MODEL_SETTINGS_FILE);
}

export function modelSettingsSecretPath(configDir: string): string {
  return path.join(configDir, MODEL_SECRET_FILE);
}
