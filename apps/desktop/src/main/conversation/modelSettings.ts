import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import {
  activateLocalModel,
  CLIENT_CONFIG_VERSION,
  type ClientAnswerConfig,
  type ClientConfig,
  defaultClientConfig,
  findSavedLocalModel,
  type LocalModelConfig,
  mergeLocalModel,
  parseClientConfig,
  readClientConfig,
  updateClientConfig,
  writeClientConfig,
} from "@answra/config";
import {
  createSystemModelCredentialStore,
  MODEL_CREDENTIAL_ACCOUNT,
  type ModelCredentialStore,
  modelCredentialAccount,
} from "@answra/credentials";
import {
  type AnswerReasoningLevel,
  chatProviderAccountId,
  type ModelSettings,
  type ModelSettingsView,
  type ModelSource,
  normalizeAnswerReasoningLevel,
  normalizeChatProviderId,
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
  /** 截图答题推理强度；缺省按 low 处理。 */
  answerReasoning?: AnswerReasoningLevel;
  /** 截图答题的厂商扩展参数；只从共享配置读取，不经渲染层提交。 */
  answerProviderOptions?: Readonly<Record<string, unknown>>;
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
  const answerReasoning = normalizeAnswerReasoningLevel(record.answerReasoning);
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
    ...(answerReasoning === undefined ? {} : { answerReasoning }),
    apiKey: apiKeyRaw ? apiKeyRaw : undefined,
  };
}

/** 渲染层摘要：full 打包版强制云端；开发态与 answer 打包版保留本地来源。 */
export function toView(
  settings: StoredModelSettings,
  saved: readonly LocalModelConfig[],
  localAvailable: boolean,
): ModelSettingsView {
  const source: ModelSource = localAvailable && settings.source === "local" ? "local" : "cloud";
  return {
    source,
    localAvailable,
    providerId: chatProviderAccountId(settings.providerId ?? ""),
    baseUrl: settings.baseUrl,
    model: settings.model,
    answerModel: settings.answerModel ?? "",
    ...(settings.answerReasoning === undefined
      ? {}
      : { answerReasoning: settings.answerReasoning }),
    configured: Boolean(settings.baseUrl && settings.model),
    saved: saved.map((item) => ({
      providerId: chatProviderAccountId(item.providerId ?? ""),
      baseUrl: item.baseUrl,
      model: item.chatModel,
    })),
  };
}

export class ModelSettingsStore {
  private current: StoredModelSettings = defaultModelSettings();
  private savedModels: readonly LocalModelConfig[] = [];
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
   * 首次调用时读盘。读盘依赖 app ready 后的 safeStorage 迁移能力，
   * 因此把读盘延迟到 init，避免模块加载时误判为不可用。
   */
  init(): Promise<void> {
    if (!this.ready) this.ready = this.load();
    return this.ready;
  }

  read(): StoredModelSettings {
    return this.current;
  }

  /** 当前生效之外的其他已保存配置；供设置页列表展示与切换。 */
  readSaved(): readonly LocalModelConfig[] {
    return this.savedModels;
  }

  async save(settings: ModelSettings): Promise<void> {
    await this.init();
    const providerId = chatProviderAccountId(settings.providerId ?? "");
    if (settings.source === "local" && settings.apiKey) {
      // Key 按 provider 各留一份：切走再切回来不用重填，也不会有别家的 Key
      // 被误用——读取永远只取当前 providerId 的 account。
      await this.credential(providerId).write(settings.apiKey);
    }
    const local = this.resolveLocal(settings);
    // 展开磁盘上的配置，只替换 model 段：tts / asr 必须原样保留，answer 只替换
    // 推理档位并保留手工 providerOptions。三个设置域共用同一个文件，
    // 任何一个域都不能重建整份配置。
    // 切换厂商时旧配置由 activateLocalModel 留在 saved，列表里还能切回来。
    const config = await updateClientConfig(this.paths.configPath, (current) => {
      const base = current ?? defaultClientConfig();
      const nextModel = activateLocalModel(base.model, settings.source, local);
      const nextAnswer = answerConfig(settings.answerReasoning, base.answer?.providerOptions);
      const { answer: _previousAnswer, ...rest } = base;
      return {
        ...rest,
        model: nextModel,
        ...(nextAnswer === undefined ? {} : { answer: nextAnswer }),
      };
    });
    this.applyConfig(config ?? defaultClientConfig());
  }

  /**
   * 切换到列表里的已保存配置：按身份从磁盘上的 `saved` 查找并激活。
   *
   * 不走 `save`：表单只提交端点与模型，会让上一家的 `answerModel` 串到这一家。
   */
  async activateSaved(target: SavedModelTarget): Promise<void> {
    await this.init();
    let found = false;
    const config = await updateClientConfig(this.paths.configPath, (current) => {
      if (current === null) return null;
      const entry = findSavedLocalModel(current.model.saved ?? [], target);
      if (entry === undefined) return current;
      found = true;
      return { ...current, model: activateLocalModel(current.model, "local", entry) };
    });
    if (!found) throw new Error("未找到该模型配置，请重新填写并保存");
    this.applyConfig(config ?? defaultClientConfig());
  }

  async clear(): Promise<void> {
    await this.init();
    await this.clearCredential(chatProviderAccountId(this.current.providerId ?? ""));
    await Promise.all([rm(this.paths.legacyPath, { force: true }), this.legacySecret.remove()]);
    // 有其它设置段时写回默认模型段而不是删文件，否则清除模型会把语音设置一起删掉。
    await updateClientConfig(this.paths.configPath, (current) => {
      if (current === null) return null;
      if (current.tts === undefined && current.asr === undefined && current.answer === undefined) {
        return null;
      }
      return { ...current, model: defaultClientConfig().model };
    });
    this.current = defaultModelSettings();
    this.savedModels = [];
  }

  private applyConfig(config: ClientConfig): void {
    this.current = storedSettings(config);
    this.savedModels = config.model.saved ?? [];
  }

  /** 仅在渲染层点开明文时调用；读当前 provider 的 Key，没有时返回 null。 */
  async revealApiKey(): Promise<string | null> {
    await this.init();
    return this.credential(chatProviderAccountId(this.current.providerId ?? "")).read();
  }

  private resolveLocal(settings: ModelSettings): LocalModelConfig {
    return mergeLocalModel(
      {
        ...(this.current.providerId === undefined ? {} : { providerId: this.current.providerId }),
        baseUrl: this.current.baseUrl,
        chatModel: this.current.model,
        ...(this.current.answerModel ? { answerModel: this.current.answerModel } : {}),
      },
      {
        providerId: settings.providerId,
        baseUrl: settings.baseUrl,
        chatModel: settings.model,
        ...(settings.answerModel === undefined ? {} : { answerModel: settings.answerModel }),
      },
    );
  }

  private async load(): Promise<void> {
    const shared = await readClientConfig(this.paths.configPath).catch((error: unknown) => {
      this.log("[model-settings] 共享配置无法读取，按默认云端处理", error);
      return null;
    });
    const legacy = await this.readLegacy();
    const config = await this.migrateLegacyConfig(shared, legacy);
    this.applyConfig(config);
    await this.migrateLegacySecrets(legacy);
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
  private async migrateLegacySecrets(legacy: LegacyStoredModelSettings | null): Promise<void> {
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
        const target = this.credential(chatProviderAccountId(this.current.providerId ?? ""));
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
  return {
    source: config.model.source,
    ...(config.model.local.providerId === undefined
      ? {}
      : { providerId: config.model.local.providerId }),
    baseUrl: config.model.local.baseUrl,
    model: config.model.local.chatModel,
    ...(config.model.local.answerModel ? { answerModel: config.model.local.answerModel } : {}),
    ...(config.answer?.reasoning === undefined ? {} : { answerReasoning: config.answer.reasoning }),
    ...(config.answer?.providerOptions === undefined
      ? {}
      : { answerProviderOptions: config.answer.providerOptions }),
  };
}

/** 合并答题段：保留手工 providerOptions，只替换推理强度；两者都空时不保留空对象。 */
function answerConfig(
  reasoning: AnswerReasoningLevel | undefined,
  providerOptions: Readonly<Record<string, unknown>> | undefined,
): ClientAnswerConfig | undefined {
  if (reasoning === undefined && providerOptions === undefined) return undefined;
  return {
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(providerOptions === undefined ? {} : { providerOptions }),
  };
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
