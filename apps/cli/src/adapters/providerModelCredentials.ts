/**
 * CLI 的模型 Key 端口：按共享配置里的当前 providerId 取 keychain account，
 * 与桌面共用 `model-api-key:<providerId>` 命名。
 *
 * 旧版 CLI 只写 `local-model-api-key`，读取时作为回退：不写回、不删除，
 * 让升级前保存的 Key 继续可用；当前 provider 已有 Key 时以它为准。
 */
import type { ClientConfig } from "@answra/config";
import {
  createSystemModelCredentialStore,
  MODEL_CREDENTIAL_ACCOUNT,
  type ModelCredentialStore,
  modelCredentialAccount,
} from "@answra/credentials";
import { chatProviderAccountId, inferChatProviderId } from "@answra/shared";

export interface ProviderModelCredentialsOptions {
  readonly readConfig: () => Promise<ClientConfig | null>;
  /** 测试注入；缺省按 `model-api-key:<providerId>` 建系统 keychain 条目。 */
  readonly createCredential?: (providerId: string) => ModelCredentialStore;
  readonly legacyCredential?: ModelCredentialStore;
}

export function createProviderModelCredentials(
  options: ProviderModelCredentialsOptions,
): ModelCredentialStore {
  const createCredential =
    options.createCredential ??
    ((providerId: string) =>
      createSystemModelCredentialStore({ account: modelCredentialAccount(providerId) }));
  const legacy =
    options.legacyCredential ??
    createSystemModelCredentialStore({ account: MODEL_CREDENTIAL_ACCOUNT });
  const stores = new Map<string, ModelCredentialStore>();

  function credential(providerId: string): ModelCredentialStore {
    const cached = stores.get(providerId);
    if (cached !== undefined) return cached;
    const created = createCredential(providerId);
    stores.set(providerId, created);
    return created;
  }

  async function currentProviderId(): Promise<string> {
    const config = await options.readConfig();
    const local = config?.model.local;
    // 磁盘配置已在解析时归一化；这里再推断一次，覆盖内存假件与手改文件。
    return chatProviderAccountId(local?.providerId ?? inferChatProviderId(local?.baseUrl ?? ""));
  }

  return {
    async read(): Promise<string | null> {
      const current = await credential(await currentProviderId()).read();
      return current ?? legacy.read();
    },
    async write(apiKey: string): Promise<void> {
      await credential(await currentProviderId()).write(apiKey);
    },
    async clear(): Promise<void> {
      await credential(await currentProviderId()).clear();
    },
  };
}
