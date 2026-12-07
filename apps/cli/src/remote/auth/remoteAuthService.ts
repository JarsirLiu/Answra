/** CLI 账号登录用例：设备码授权、加锁刷新与登出；HTTP 与持久化由注入实现承担。 */

import { setTimeout as delay } from "node:timers/promises";
import { REMOTE_SERVICE_BASE_URL } from "@answra/shared/schema";
import { readAccount, readRefreshTokenPair, type TokenPair } from "./authPayload";
import { createDeviceAuth, type DeviceAuth, type DeviceCodeGrant } from "./deviceAuth";
import { createPkceChallenge } from "./pkce";
import {
  RemoteAuthLoginError,
  RemoteAuthRequiredError,
  RemoteAuthTransientError,
  ServiceAuthHttpError,
} from "./serviceAuthErrors";
import { createServiceAuthHttp, type ServiceAuthHttp } from "./serviceAuthHttp";
import { type AuthDeviceDescriptor, SERVICE_AUTH_PATHS } from "./serviceEndpoints";
import type { ServiceAuthRecord, ServiceAuthStore } from "./store/serviceAuthStore";

export type { RemoteAuthLoginFailure } from "./serviceAuthErrors";
export {
  RemoteAuthLoginError,
  RemoteAuthRequiredError,
  RemoteAuthTransientError,
} from "./serviceAuthErrors";

const LOGIN_EXPIRED_MESSAGE = "授权已过期，请重新登录。";
const LOGIN_DENIED_MESSAGE = "已拒绝授权。";
const LOGIN_INVALID_MESSAGE = "授权码无效，请重新登录。";
const RELOGIN_MESSAGE = "登录已过期，请重新登录。";

export interface RemoteAuthStatus {
  signedIn: boolean;
  expiresAt: number | null;
  account: string | null;
}

/** 设备码提示：URL 与代码始终由调用方展示，浏览器只是便利手段。 */
export interface DeviceLoginPrompt {
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete: string;
  readonly expiresAt: number;
}

export interface RemoteAuthLoginOptions {
  onDeviceCode?: (prompt: DeviceLoginPrompt) => void | Promise<void>;
}

export interface RemoteAuthPort {
  login(options?: RemoteAuthLoginOptions): Promise<RemoteAuthStatus>;
  status(): Promise<RemoteAuthStatus>;
  logout(): Promise<RemoteAuthStatus>;
  getAccessToken(): Promise<string>;
}

export interface RemoteAuthDependencies {
  store: ServiceAuthStore;
  device: () => Promise<AuthDeviceDescriptor>;
  apiBaseUrl?: string;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** 登录成功后清理旧版 keychain 条目；实现自行吞掉不可用错误。 */
  clearLegacyCredential?: () => Promise<void>;
}

export class RemoteAuthService implements RemoteAuthPort {
  private readonly store: ServiceAuthStore;
  private readonly device: () => Promise<AuthDeviceDescriptor>;
  private readonly deviceAuth: DeviceAuth;
  private readonly http: ServiceAuthHttp;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly clearLegacyCredential?: () => Promise<void>;

  constructor(deps: RemoteAuthDependencies) {
    this.store = deps.store;
    this.device = deps.device;
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => delay(ms));
    this.clearLegacyCredential = deps.clearLegacyCredential;
    this.http = createServiceAuthHttp({
      apiBaseUrl: deps.apiBaseUrl ?? REMOTE_SERVICE_BASE_URL,
      ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
    });
    this.deviceAuth = createDeviceAuth({ http: this.http, now: this.now });
  }

  async login(options: RemoteAuthLoginOptions = {}): Promise<RemoteAuthStatus> {
    try {
      const pkce = createPkceChallenge();
      const device = await this.device();
      const grant = await this.deviceAuth.requestCode({
        device,
        codeChallenge: pkce.challenge,
      });
      const expiresAt = this.now() + grant.expiresInSeconds * 1000;
      await options.onDeviceCode?.({
        userCode: grant.userCode,
        verificationUri: grant.verificationUri,
        verificationUriComplete: grant.verificationUriComplete,
        expiresAt,
      });
      return await this.awaitApproval(grant, pkce.verifier, expiresAt);
    } catch (error) {
      throw asTransient(error);
    }
  }

  async status(): Promise<RemoteAuthStatus> {
    const record = await this.store.read();
    return record === null ? signedOut() : statusFrom(record);
  }

  async logout(): Promise<RemoteAuthStatus> {
    // 在锁内读取并清空：拿到的一定是当前 refresh token，避免撤销已被轮换掉的旧 token
    const refreshToken = await this.store.withLock(async () => {
      const current = await this.store.read();
      await this.store.clear();
      return current?.refreshToken ?? null;
    });
    if (refreshToken !== null) {
      // 撤销失败不影响本地登出；残留 refresh token 会随会话失效
      await this.revoke(refreshToken).catch(() => undefined);
    }
    return signedOut();
  }

  async getAccessToken(): Promise<string> {
    const record = await this.store.read();
    if (record === null) throw new RemoteAuthRequiredError();
    if (this.isFresh(record)) return record.accessToken;
    return this.store.withLock(async () => {
      // 拿到锁后重新读：其他进程可能已经完成刷新
      const current = await this.store.read();
      if (current === null) throw new RemoteAuthRequiredError();
      if (this.isFresh(current)) return current.accessToken;
      return (await this.refreshLocked(current)).accessToken;
    });
  }

  private async awaitApproval(
    grant: DeviceCodeGrant,
    codeVerifier: string,
    expiresAt: number,
  ): Promise<RemoteAuthStatus> {
    let intervalMs = grant.intervalSeconds * 1000;
    for (;;) {
      const remainingMs = expiresAt - this.now();
      if (remainingMs <= 0) throw new RemoteAuthLoginError("expired", LOGIN_EXPIRED_MESSAGE);
      await this.sleep(Math.min(intervalMs, remainingMs));

      const poll = await this.deviceAuth.poll({
        deviceCode: grant.deviceCode,
        codeVerifier,
      });
      switch (poll.status) {
        case "pending":
          break;
        case "slowDown":
          intervalMs = poll.intervalSeconds * 1000;
          break;
        case "approved":
          return this.completeLogin(poll.tokens);
        case "denied":
          throw new RemoteAuthLoginError("denied", LOGIN_DENIED_MESSAGE);
        case "expired":
          throw new RemoteAuthLoginError("expired", LOGIN_EXPIRED_MESSAGE);
        case "invalid":
          throw new RemoteAuthLoginError("invalid", LOGIN_INVALID_MESSAGE);
      }
    }
  }

  private async completeLogin(tokens: TokenPair): Promise<RemoteAuthStatus> {
    // 账户名只用于展示；拉取失败不影响已经生效的登录态
    const account = await this.fetchAccount(tokens.accessToken).catch(() => null);
    const record: ServiceAuthRecord = { ...tokens, account };
    await this.store.withLock(() => this.store.write(record));
    await this.clearLegacyCredential?.();
    return statusFrom(record);
  }

  /** 只允许在 withLock 内调用：refresh token 轮换时并发刷新会互相作废。 */
  private async refreshLocked(record: ServiceAuthRecord): Promise<ServiceAuthRecord> {
    let body: unknown;
    try {
      body = await this.http.post(SERVICE_AUTH_PATHS.refresh, {
        refresh_token: record.refreshToken,
        device: await this.device(),
      });
    } catch (error) {
      if (error instanceof ServiceAuthHttpError && isRejected(error.status)) {
        await this.store.clear();
        throw new RemoteAuthRequiredError(RELOGIN_MESSAGE);
      }
      throw asTransient(error);
    }

    const updated: ServiceAuthRecord = {
      ...readRefreshTokenPair(body, this.now()),
      account: record.account,
    };
    await this.store.write(updated);
    return updated;
  }

  private async revoke(refreshToken: string): Promise<void> {
    await this.http.post(SERVICE_AUTH_PATHS.revoke, {
      refresh_token: refreshToken,
      device: await this.device(),
    });
  }

  private async fetchAccount(accessToken: string): Promise<string | null> {
    return readAccount(await this.http.get(SERVICE_AUTH_PATHS.profile, { accessToken }));
  }

  private isFresh(record: ServiceAuthRecord): boolean {
    return record.expiresAt - this.now() > 0;
  }
}

function isRejected(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

function asTransient(error: unknown): unknown {
  if (error instanceof RemoteAuthTransientError) return error;
  if (error instanceof ServiceAuthHttpError) {
    return new RemoteAuthTransientError("登录服务暂时不可用，请稍后重试。", { cause: error });
  }
  return error;
}

function statusFrom(record: ServiceAuthRecord): RemoteAuthStatus {
  return { signedIn: true, expiresAt: record.expiresAt, account: record.account };
}

function signedOut(): RemoteAuthStatus {
  return { signedIn: false, expiresAt: null, account: null };
}
