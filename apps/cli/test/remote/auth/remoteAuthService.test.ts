import { describe, expect, it, vi } from "vitest";
import {
  type DeviceLoginPrompt,
  RemoteAuthLoginError,
  RemoteAuthRequiredError,
  RemoteAuthService,
} from "../../../src/remote/auth/remoteAuthService";
import type {
  ServiceAuthRecord,
  ServiceAuthStore,
} from "../../../src/remote/auth/store/serviceAuthStore";

const NOW = 1_800_000_000_000;
const DEVICE = { id: "device-1", name: "prod-01", os: "linux" };
const API_BASE = "https://api.answra.test";

interface FakeStore extends ServiceAuthStore {
  current(): ServiceAuthRecord | null;
}

function createStore(initial: ServiceAuthRecord | null = null): FakeStore {
  let record = initial;
  let queue: Promise<unknown> = Promise.resolve();
  return {
    read: async () => record,
    write: async (next) => {
      record = next;
    },
    clear: async () => {
      record = null;
    },
    withLock: <T>(work: () => Promise<T>): Promise<T> => {
      const run = queue.then(work, work);
      queue = run.catch(() => undefined);
      return run;
    },
    current: () => record,
  };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ code: 0, message: "ok", data }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function requestUrl(input: string | URL | Request): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

describe("RemoteAuthService", () => {
  it("completes device login after pending and slow_down polls", async () => {
    const store = createStore();
    const requests: Array<{ url: string; method: string; body: unknown }> = [];
    const prompts: DeviceLoginPrompt[] = [];
    const sleeps: number[] = [];
    const clearLegacyCredential = vi.fn(async () => undefined);
    let clock = NOW;
    let polls = 0;

    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = requestUrl(input);
      requests.push({
        url,
        method: init?.method ?? "GET",
        body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      });
      if (url === `${API_BASE}/api/v1/auth/device/code`) {
        return jsonResponse({
          device_code: "device-code-1",
          user_code: "ABCD-EFGH",
          verification_uri: "https://colorect.cloud/zh/device",
          verification_uri_complete: "https://colorect.cloud/zh/device?user_code=ABCD-EFGH",
          expires_in: 600,
          interval: 5,
        });
      }
      if (url === `${API_BASE}/api/v1/auth/device/token`) {
        polls += 1;
        if (polls === 1) return jsonResponse({ status: "pending" });
        if (polls === 2) return jsonResponse({ status: "slow_down", interval: 2 });
        return jsonResponse({
          status: "approved",
          device_access_token: "access-1",
          device_refresh_token: "refresh-1",
          expires_in: 3600,
        });
      }
      if (url === `${API_BASE}/api/v1/auth/me`) {
        return jsonResponse({ email: "dev@example.com" });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const service = new RemoteAuthService({
      store,
      device: async () => DEVICE,
      apiBaseUrl: API_BASE,
      fetch: fetchImpl,
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      clearLegacyCredential,
    });

    const status = await service.login({
      onDeviceCode: (prompt) => {
        prompts.push(prompt);
      },
    });

    expect(status).toMatchObject({ signedIn: true, account: "dev@example.com" });
    expect(prompts).toEqual([
      {
        userCode: "ABCD-EFGH",
        verificationUri: "https://colorect.cloud/zh/device",
        verificationUriComplete: "https://colorect.cloud/zh/device?user_code=ABCD-EFGH",
        expiresAt: NOW + 600_000,
      },
    ]);
    expect(sleeps).toEqual([5000, 5000, 2000]);
    expect(store.current()).toMatchObject({
      accessToken: "access-1",
      refreshToken: "refresh-1",
      account: "dev@example.com",
    });
    expect(clearLegacyCredential).toHaveBeenCalledTimes(1);
    expect(requests[0]).toEqual({
      url: `${API_BASE}/api/v1/auth/device/code`,
      method: "POST",
      body: {
        client_id: "answra-cli",
        device: DEVICE,
        code_challenge: expect.any(String),
        code_challenge_method: "S256",
      },
    });
    expect(requests[1]).toMatchObject({
      url: `${API_BASE}/api/v1/auth/device/token`,
      method: "POST",
      body: {
        device_code: "device-code-1",
        client_id: "answra-cli",
        code_verifier: expect.any(String),
      },
    });
  });

  it.each([
    ["denied", "已拒绝授权。"],
    ["expired", "授权已过期，请重新登录。"],
    ["invalid", "授权码无效，请重新登录。"],
  ] as const)("fails login with reason %s", async (status, message) => {
    const service = new RemoteAuthService({
      store: createStore(),
      device: async () => DEVICE,
      apiBaseUrl: API_BASE,
      fetch: (async (input: string | URL | Request) => {
        const url = requestUrl(input);
        if (url.endsWith("/auth/device/code")) {
          return jsonResponse({
            device_code: "device-code-1",
            user_code: "ABCD-EFGH",
            verification_uri: "https://colorect.cloud/zh/device",
            verification_uri_complete: "https://colorect.cloud/zh/device?user_code=ABCD-EFGH",
            expires_in: 600,
            interval: 5,
          });
        }
        return jsonResponse({ status });
      }) as typeof fetch,
      now: () => NOW,
      sleep: async () => undefined,
    });

    const error = await service.login().catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(RemoteAuthLoginError);
    expect(error).toMatchObject({ reason: status, message });
  });

  it("refreshes once when two callers race on an expired token", async () => {
    const store = createStore({
      accessToken: "expired-access",
      refreshToken: "refresh-1",
      expiresAt: NOW - 1,
      account: "dev@example.com",
    });
    let refreshes = 0;
    const service = new RemoteAuthService({
      store,
      device: async () => DEVICE,
      apiBaseUrl: API_BASE,
      fetch: (async (input: string | URL | Request) => {
        if (!requestUrl(input).endsWith("/api/v1/auth/refresh")) {
          return new Response("not found", { status: 404 });
        }
        refreshes += 1;
        return jsonResponse({
          access_token: `access-${refreshes}`,
          refresh_token: `refresh-${refreshes}`,
          expires_in: 3600,
        });
      }) as typeof fetch,
      now: () => NOW,
    });

    const tokens = await Promise.all([service.getAccessToken(), service.getAccessToken()]);

    expect(refreshes).toBe(1);
    expect(tokens).toEqual(["access-1", "access-1"]);
    expect(store.current()).toMatchObject({ accessToken: "access-1", refreshToken: "refresh-1" });
  });

  it("clears the store when the refresh token is rejected", async () => {
    const store = createStore({
      accessToken: "expired-access",
      refreshToken: "refresh-1",
      expiresAt: NOW - 1,
      account: "dev@example.com",
    });
    const service = new RemoteAuthService({
      store,
      device: async () => DEVICE,
      apiBaseUrl: API_BASE,
      fetch: (async () => new Response("unauthorized", { status: 401 })) as typeof fetch,
      now: () => NOW,
    });

    await expect(service.getAccessToken()).rejects.toBeInstanceOf(RemoteAuthRequiredError);
    expect(store.current()).toBeNull();
  });

  it("returns the stored token without touching the network while fresh", async () => {
    const fetchImpl = vi.fn();
    const service = new RemoteAuthService({
      store: createStore({
        accessToken: "fresh-access",
        refreshToken: "refresh-1",
        expiresAt: NOW + 60_000,
        account: null,
      }),
      device: async () => DEVICE,
      apiBaseUrl: API_BASE,
      fetch: fetchImpl as unknown as typeof fetch,
      now: () => NOW,
    });

    await expect(service.getAccessToken()).resolves.toBe("fresh-access");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("revokes the refresh token and clears the store on logout", async () => {
    const store = createStore({
      accessToken: "access-1",
      refreshToken: "refresh-1",
      expiresAt: NOW + 60_000,
      account: "dev@example.com",
    });
    const revoked: unknown[] = [];
    const service = new RemoteAuthService({
      store,
      device: async () => DEVICE,
      apiBaseUrl: API_BASE,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        if (requestUrl(input).endsWith("/api/v1/auth/logout")) {
          revoked.push(init?.body === undefined ? undefined : JSON.parse(String(init.body)));
          return jsonResponse(null);
        }
        return new Response("not found", { status: 404 });
      }) as typeof fetch,
      now: () => NOW,
    });

    await expect(service.logout()).resolves.toEqual({
      signedIn: false,
      expiresAt: null,
      account: null,
    });
    expect(revoked).toEqual([{ refresh_token: "refresh-1", device: DEVICE }]);
    expect(store.current()).toBeNull();
  });

  it("keeps the local logout successful when revoke fails", async () => {
    const store = createStore({
      accessToken: "access-1",
      refreshToken: "refresh-1",
      expiresAt: NOW + 60_000,
      account: null,
    });
    const service = new RemoteAuthService({
      store,
      device: async () => DEVICE,
      apiBaseUrl: API_BASE,
      fetch: (async () => new Response("unavailable", { status: 503 })) as typeof fetch,
      now: () => NOW,
    });

    await expect(service.logout()).resolves.toMatchObject({ signedIn: false });
    expect(store.current()).toBeNull();
  });
});
