/** AnswraSite 设备码与令牌端点；站点地址由组合根注入，这里只定义路径与客户端标识。 */

export const CLI_DEVICE_CLIENT_ID = "answra-cli";

export const SERVICE_AUTH_PATHS = {
  deviceCode: "/api/v1/auth/device/code",
  deviceToken: "/api/v1/auth/device/token",
  refresh: "/api/v1/auth/refresh",
  revoke: "/api/v1/auth/logout",
  profile: "/api/v1/auth/me",
} as const;

export interface AuthDeviceDescriptor {
  id: string;
  name: string;
  os: string;
}
