/** 设备码协议（RFC 8628 风格）：申请 device_code 与单次轮询；不等待、不打印、不落盘。 */
import {
  asRecord,
  readDeviceTokenPair,
  requirePositiveNumber,
  requireString,
  type TokenPair,
} from "./authPayload";
import { RemoteAuthTransientError } from "./serviceAuthErrors";
import type { ServiceAuthHttp } from "./serviceAuthHttp";
import {
  type AuthDeviceDescriptor,
  CLI_DEVICE_CLIENT_ID,
  SERVICE_AUTH_PATHS,
} from "./serviceEndpoints";

export interface DeviceCodeGrant {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete: string;
  readonly expiresInSeconds: number;
  readonly intervalSeconds: number;
}

export type DeviceTokenPoll =
  | { readonly status: "pending" }
  | { readonly status: "slowDown"; readonly intervalSeconds: number }
  | { readonly status: "approved"; readonly tokens: TokenPair }
  | { readonly status: "expired" }
  | { readonly status: "denied" }
  | { readonly status: "invalid" };

export interface RequestDeviceCodeInput {
  readonly device: AuthDeviceDescriptor;
  readonly codeChallenge: string;
}

export interface PollDeviceTokenInput {
  readonly deviceCode: string;
  readonly codeVerifier: string;
}

export interface DeviceAuth {
  requestCode(input: RequestDeviceCodeInput): Promise<DeviceCodeGrant>;
  poll(input: PollDeviceTokenInput): Promise<DeviceTokenPoll>;
}

export interface DeviceAuthOptions {
  readonly http: ServiceAuthHttp;
  readonly now: () => number;
}

export function createDeviceAuth({ http, now }: DeviceAuthOptions): DeviceAuth {
  return {
    async requestCode({ device, codeChallenge }) {
      return readDeviceCodeGrant(
        await http.post(SERVICE_AUTH_PATHS.deviceCode, {
          client_id: CLI_DEVICE_CLIENT_ID,
          device,
          code_challenge: codeChallenge,
          code_challenge_method: "S256",
        }),
      );
    },
    async poll({ deviceCode, codeVerifier }) {
      return readDeviceTokenPoll(
        await http.post(SERVICE_AUTH_PATHS.deviceToken, {
          device_code: deviceCode,
          client_id: CLI_DEVICE_CLIENT_ID,
          code_verifier: codeVerifier,
        }),
        now(),
      );
    },
  };
}

function readDeviceCodeGrant(value: unknown): DeviceCodeGrant {
  const record = asRecord(value, "设备码响应");
  return {
    deviceCode: requireString(record.device_code, "device_code"),
    userCode: requireString(record.user_code, "user_code"),
    verificationUri: requireString(record.verification_uri, "verification_uri"),
    verificationUriComplete: requireString(
      record.verification_uri_complete,
      "verification_uri_complete",
    ),
    expiresInSeconds: requirePositiveNumber(record.expires_in, "expires_in"),
    intervalSeconds: requirePositiveNumber(record.interval, "interval"),
  };
}

function readDeviceTokenPoll(value: unknown, now: number): DeviceTokenPoll {
  const record = asRecord(value, "设备码状态");
  const status = requireString(record.status, "status");
  switch (status) {
    case "pending":
      return { status: "pending" };
    case "slow_down":
      return {
        status: "slowDown",
        intervalSeconds: requirePositiveNumber(record.interval, "interval"),
      };
    case "approved":
      return { status: "approved", tokens: readDeviceTokenPair(record, now) };
    case "expired":
      return { status: "expired" };
    case "denied":
      return { status: "denied" };
    case "invalid":
      return { status: "invalid" };
    default:
      throw new RemoteAuthTransientError(`登录服务返回了未知的设备码状态：${status}`);
  }
}
