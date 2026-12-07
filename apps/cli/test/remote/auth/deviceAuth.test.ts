import { describe, expect, it, vi } from "vitest";
import { createDeviceAuth } from "../../../src/remote/auth/deviceAuth";
import type { ServiceAuthHttp } from "../../../src/remote/auth/serviceAuthHttp";

const NOW = 1_800_000_000_000;
const DEVICE = { id: "device-1", name: "prod-01", os: "linux" };

describe("createDeviceAuth", () => {
  it("requests a device code with the descriptor and PKCE challenge", async () => {
    const post = vi.fn(async () => ({
      device_code: "device-code-1",
      user_code: "ABCD-EFGH",
      verification_uri: "https://colorect.cloud/zh/device",
      verification_uri_complete: "https://colorect.cloud/zh/device?user_code=ABCD-EFGH",
      expires_in: 600,
      interval: 5,
    }));
    const auth = createDeviceAuth({ http: httpWithPost(post), now: () => NOW });

    await expect(
      auth.requestCode({ device: DEVICE, codeChallenge: "challenge-1" }),
    ).resolves.toEqual({
      deviceCode: "device-code-1",
      userCode: "ABCD-EFGH",
      verificationUri: "https://colorect.cloud/zh/device",
      verificationUriComplete: "https://colorect.cloud/zh/device?user_code=ABCD-EFGH",
      expiresInSeconds: 600,
      intervalSeconds: 5,
    });
    expect(post).toHaveBeenCalledWith("/api/v1/auth/device/code", {
      client_id: "answra-cli",
      device: DEVICE,
      code_challenge: "challenge-1",
      code_challenge_method: "S256",
    });
  });

  it("maps pending and slow_down polls", async () => {
    const pending = createDeviceAuth({
      http: httpWithPost(vi.fn(async () => ({ status: "pending" }))),
      now: () => NOW,
    });
    await expect(
      pending.poll({ deviceCode: "device-code-1", codeVerifier: "verifier-1" }),
    ).resolves.toEqual({ status: "pending" });

    const slowDown = createDeviceAuth({
      http: httpWithPost(vi.fn(async () => ({ status: "slow_down", interval: 10 }))),
      now: () => NOW,
    });
    await expect(
      slowDown.poll({ deviceCode: "device-code-1", codeVerifier: "verifier-1" }),
    ).resolves.toEqual({ status: "slowDown", intervalSeconds: 10 });
  });

  it("maps terminal poll states without reading tokens", async () => {
    for (const status of ["expired", "denied", "invalid"] as const) {
      const auth = createDeviceAuth({
        http: httpWithPost(vi.fn(async () => ({ status }))),
        now: () => NOW,
      });
      await expect(
        auth.poll({ deviceCode: "device-code-1", codeVerifier: "verifier-1" }),
      ).resolves.toEqual({ status });
    }
  });

  it("reads approved tokens with the expiry skew applied", async () => {
    const auth = createDeviceAuth({
      http: httpWithPost(
        vi.fn(async () => ({
          status: "approved",
          device_access_token: "access-1",
          device_refresh_token: "refresh-1",
          expires_in: 3600,
        })),
      ),
      now: () => NOW,
    });

    await expect(
      auth.poll({ deviceCode: "device-code-1", codeVerifier: "verifier-1" }),
    ).resolves.toEqual({
      status: "approved",
      tokens: { accessToken: "access-1", refreshToken: "refresh-1", expiresAt: NOW + 3_540_000 },
    });
  });

  it("rejects an approved poll that only carries generic token fields", async () => {
    const auth = createDeviceAuth({
      http: httpWithPost(
        vi.fn(async () => ({
          status: "approved",
          access_token: "access-1",
          refresh_token: "refresh-1",
          expires_in: 3600,
        })),
      ),
      now: () => NOW,
    });

    await expect(
      auth.poll({ deviceCode: "device-code-1", codeVerifier: "verifier-1" }),
    ).rejects.toThrow("device_access_token");
  });

  it("rejects an unknown poll status instead of guessing", async () => {
    const auth = createDeviceAuth({
      http: httpWithPost(vi.fn(async () => ({ status: "surprise" }))),
      now: () => NOW,
    });

    await expect(
      auth.poll({ deviceCode: "device-code-1", codeVerifier: "verifier-1" }),
    ).rejects.toThrow("登录服务返回了未知的设备码状态：surprise");
  });

  it("rejects a grant without a verification URL", async () => {
    const auth = createDeviceAuth({
      http: httpWithPost(vi.fn(async () => ({ device_code: "device-code-1" }))),
      now: () => NOW,
    });

    await expect(
      auth.requestCode({ device: DEVICE, codeChallenge: "challenge-1" }),
    ).rejects.toThrow("user_code");
  });
});

function httpWithPost(post: (path: string, body: unknown) => Promise<unknown>): ServiceAuthHttp {
  return {
    get: vi.fn(async () => null),
    post,
  };
}
