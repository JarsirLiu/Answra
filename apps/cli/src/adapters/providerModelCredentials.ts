/**
 * CLI 的模型 Key 端口：按共享配置里的当前 providerId 取 keychain account，
 * 与桌面共用 `model-api-key:<providerId>` 命名。
 *
 * 同时提供显式 providerId 的 `has` / `set`：`/provider` 需要在当前配置不变的情况下
 * 查看和修改任意厂商的 Key，不能先切走再改。
 *
 * 旧版 CLI 只写 `local-model-api-key`。这里在首次读取时把它一次性迁移到当前厂商的
 * `model-api-key:<providerId>` 并删除旧账户，之后只读按厂商的 account：长期回退会让
 * 清除无效，也会让切到别家后继续使用上一家的 Key。
 */
import type { ClientConfig } from "@answra/config";
import {
  createSystemModelCredentialStore,
  MODEL_CREDENTIAL_ACCOUNT,
  type ModelCredentialStore,
  modelCredentialAccount,
} from "@answra/credentials";
import { chatProviderAccountId, inferChatProviderId } from "@answra/shared";
import type { ProviderKeyStore } from "../model/ports";

export interface ProviderModelCredentials extends ModelCredentialStore, ProviderKeyStore {}

export interface ProviderModelCredentialsOptions {
  readonly readConfig: () => Promise<ClientConfig | null>;
  /** 测试注入；缺省按 `model-api-key:<providerId>` 建系统 keychain 条目。 */
  readonly createCredential?: (providerId: string) => ModelCredentialStore;
  readonly legacyCredential?: ModelCredentialStore;
}

export function createProviderModelCredentials(
  options: ProviderModelCredentialsOptions,
): ProviderModelCredentials {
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

  /** 显式目标先收敛到 keychain 身份；目录外 id 与自定义端点共用 `custom`。 */
  function providerAccount(providerId: string): string {
    return chatProviderAccountId(providerId);
  }

  /** 把旧单账户的 Key 落到指定厂商名下；写入成功后才删除旧账户。 */
  async function migrateLegacy(providerId: string, legacyValue: string): Promise<void> {
    await credential(providerId).write(legacyValue);
    await legacy.clear();
  }

  /**
   * 读取当前厂商的 Key；命中旧单账户时一次性迁移到按厂商 account 并删除旧账户。
   *
   * 迁移失败向上抛，保持 keychain fail-closed：不留下“读到但没落盘”的模糊状态。
   */
  async function readCurrent(providerId: string): Promise<string | null> {
    const current = await credential(providerId).read();
    if (current !== null) return current;
    const legacyValue = await legacy.read();
    if (legacyValue === null) return null;
    await migrateLegacy(providerId, legacyValue);
    return legacyValue;
  }

  return {
    async read(): Promise<string | null> {
      return readCurrent(await currentProviderId());
    },
    async write(apiKey: string): Promise<void> {
      const providerId = await currentProviderId();
      await credential(providerId).write(apiKey);
      // 当前厂商已有权威 Key，旧单账户不再有读取路径，直接清掉。
      await legacy.clear();
    },
    async clear(): Promise<void> {
      const providerId = await currentProviderId();
      await credential(providerId).clear();
      await legacy.clear();
    },
    async has(providerId: string): Promise<boolean> {
      const account = providerAccount(providerId);
      if ((await credential(account).read()) !== null) return true;
      // 旧账户只对当前厂商可见；命中时立即迁移，避免用户随后切换时把它记到别家名下。
      if (account !== (await currentProviderId())) return false;
      const legacyValue = await legacy.read();
      if (legacyValue === null) return false;
      await migrateLegacy(account, legacyValue);
      return true;
    },
    async set(providerId: string, apiKey: string): Promise<void> {
      const account = providerAccount(providerId);
      const store = credential(account);
      const value = apiKey.trim();
      if (value === "") await store.clear();
      else await store.write(value);
      // 清当前厂商必须同步清旧账户，否则下一次 read 会把旧 Key 又迁回来。
      if (account === (await currentProviderId())) await legacy.clear();
    },
  };
}
