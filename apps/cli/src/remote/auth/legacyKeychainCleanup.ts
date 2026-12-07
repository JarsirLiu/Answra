/** 清理旧版 CLI keychain 登录态：只删除，不读取，也不作为登录态来源。 */
import { createSystemModelCredentialStore, MODEL_CREDENTIAL_SERVICE } from "@answra/credentials";

const LEGACY_REMOTE_SERVICE_AUTH_ACCOUNT = "remote-service-auth";

export async function clearLegacyServiceAuthKeychain(): Promise<void> {
  try {
    await createSystemModelCredentialStore({
      service: MODEL_CREDENTIAL_SERVICE,
      account: LEGACY_REMOTE_SERVICE_AUTH_ACCOUNT,
    }).clear();
  } catch {
    // 旧条目只是遗留数据：keychain 不可用或条目不存在都不影响当前登录态
  }
}
