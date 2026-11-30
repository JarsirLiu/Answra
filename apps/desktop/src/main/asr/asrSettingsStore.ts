/**
 * ASR 设置：非 secret 字段写共享 config.json 的 `asr` 段，Key 写独立 keychain account。
 *
 * 不发起转录、不读音频；只负责归一化、单 provider 配置、能力声明与凭据读写。
 * Key 明文只经 `revealApiKey` 与 `resolveTranscription` 显式读取，`view()` 只给 `hasApiKey`。
 */

import { createAsrProviderPort, notConfiguredError } from "@answra/asr";
import {
  CLIENT_CONFIG_VERSION,
  type ClientAsrConfig,
  type ClientAsrProviderConfig,
  defaultClientAsrConfig,
  defaultClientConfig,
  parseClientAsrConfig,
  readClientConfig,
} from "@answra/config";
import {
  asrCredentialAccount,
  createSystemModelCredentialStore,
  type ModelCredentialStore,
} from "@answra/credentials";
import type {
  AsrProviderCapabilities,
  AsrProviderConfig,
  AsrProviderDraft,
  AsrSettingsPatch,
  AsrSettingsView,
  AsrTranscriptionConfig,
} from "@answra/shared";
import { updateClientConfig } from "../config/clientConfigFile";

export interface AsrSettingsStoreOptions {
  readonly configPath: string;
  /** 测试注入；缺省使用系统 keychain 的 `asr-api-key:<providerId>` account。 */
  readonly createCredential?: (providerId: string) => ModelCredentialStore;
  readonly log?: (message: string, error?: unknown) => void;
}

export class AsrSettingsStore {
  private current: ClientAsrConfig = defaultClientAsrConfig();
  private readonly credentials = new Map<string, ModelCredentialStore>();
  private ready?: Promise<void>;

  constructor(private readonly options: AsrSettingsStoreOptions) {}

  init(): Promise<void> {
    this.ready ??= this.load();
    return this.ready;
  }

  read(): ClientAsrConfig {
    return this.current;
  }

  async view(): Promise<AsrSettingsView> {
    await this.init();
    return {
      provider: this.current.provider === null ? null : await this.viewOf(this.current.provider),
    };
  }

  /** 整体替换当前 provider；`apiKey` 留空表示沿用已保存的 Key。 */
  async save(patch: AsrSettingsPatch): Promise<AsrSettingsView> {
    await this.init();
    const base = this.current;
    const next = parseClientAsrConfig({
      provider:
        patch.provider === undefined
          ? base.provider
          : patch.provider === null
            ? null
            : storedProviderOf(patch.provider),
    });
    if (next === undefined) throw new Error("ASR 设置无效。");

    if (patch.provider !== undefined) {
      await this.syncCredential(base.provider, next.provider, patch.provider);
    }

    const written = await updateClientConfig(this.options.configPath, (existing) => ({
      version: CLIENT_CONFIG_VERSION,
      model: existing?.model ?? defaultClientConfig().model,
      ...(existing?.answer === undefined ? {} : { answer: existing.answer }),
      ...(existing?.tts === undefined ? {} : { tts: existing.tts }),
      asr: next,
    }));
    if (written === null) throw new Error("ASR 设置写入失败。");

    this.current = next;
    return this.view();
  }

  /** 设置页显式点开明文时调用；provider 不匹配时返回 null。 */
  async revealApiKey(providerId: string): Promise<string | null> {
    await this.init();
    if (this.current.provider?.id !== providerId) return null;
    return this.readApiKey(providerId);
  }

  /** 转录服务读取 Key；keychain 不可用时抛错，不回退明文。 */
  async readApiKey(providerId: string): Promise<string | null> {
    return this.credential(providerId).read();
  }

  /**
   * 解析本次会话的云端转录配置。只有显式配置 provider 才走云端；
   * 未配置返回 undefined 走本地引擎，Key 缺失则抛错，不做静默 fallback。
   */
  async resolveTranscription(): Promise<AsrTranscriptionConfig | undefined> {
    await this.init();
    if (this.current.provider === null) return undefined;
    const apiKey = await this.readApiKey(this.current.provider.id);
    if (apiKey === null || apiKey.trim() === "") throw notConfiguredError();
    return {
      protocol: this.current.provider.protocol,
      baseUrl: this.current.provider.baseUrl,
      model: this.current.provider.model,
      apiKey,
    };
  }

  private async viewOf(provider: ClientAsrProviderConfig): Promise<AsrProviderConfig> {
    return {
      ...provider,
      hasApiKey: await this.hasApiKey(provider.id),
      capabilities: capabilitiesOf(provider),
    };
  }

  private async hasApiKey(providerId: string): Promise<boolean> {
    try {
      return (await this.readApiKey(providerId)) !== null;
    } catch (error) {
      this.options.log?.("[asr-settings] 系统凭据库不可用，无法读取已保存的 Key", error);
      return false;
    }
  }

  private async syncCredential(
    previous: ClientAsrProviderConfig | null,
    next: ClientAsrProviderConfig | null,
    draft: AsrProviderDraft | null,
  ): Promise<void> {
    if (previous !== null && previous.id !== next?.id) {
      try {
        await this.credential(previous.id).clear();
      } catch (error) {
        this.options.log?.("[asr-settings] 更换 provider 时无法清理旧 Key", error);
      }
    }
    const apiKey = draft?.apiKey?.trim();
    if (next === null || apiKey === undefined || apiKey === "") return;
    await this.credential(next.id).write(apiKey);
  }

  private credential(providerId: string): ModelCredentialStore {
    const cached = this.credentials.get(providerId);
    if (cached !== undefined) return cached;
    const created =
      this.options.createCredential?.(providerId) ??
      createSystemModelCredentialStore({ account: asrCredentialAccount(providerId) });
    this.credentials.set(providerId, created);
    return created;
  }

  private async load(): Promise<void> {
    try {
      const config = await readClientConfig(this.options.configPath);
      this.current = config?.asr ?? defaultClientAsrConfig();
    } catch (error) {
      this.options.log?.("[asr-settings] 共享配置无法读取，按本地模式处理", error);
      this.current = defaultClientAsrConfig();
    }
  }
}

/** 能力声明只来自 adapter 常量；构造 port 不发起请求。 */
function capabilitiesOf(provider: ClientAsrProviderConfig): AsrProviderCapabilities {
  return createAsrProviderPort(provider.protocol, {
    baseUrl: provider.baseUrl,
    model: provider.model,
    apiKey: "",
  }).capabilities;
}

function storedProviderOf(draft: AsrProviderDraft): ClientAsrProviderConfig {
  return {
    id: draft.id,
    label: draft.label,
    protocol: draft.protocol,
    baseUrl: draft.baseUrl,
    model: draft.model,
  };
}
