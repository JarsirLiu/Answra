import { z } from "zod";

/**
 * 官方 AnswraSite 基地址；CLI 与桌面端共用同一站点。
 * 官方客户端固定使用，不提供用户覆盖入口。
 */
export const REMOTE_SERVICE_BASE_URL = "https://colorect.cloud";

/** 官方客户端的远程服务固定路径；不提供用户覆盖入口。 */
export const REMOTE_SIGNALING_TICKET_PATH = "/api/v1/remote/signaling-ticket";
export const REMOTE_SIGNALING_PATH = "/api/v1/remote/signaling";
export const REMOTE_SIGNALING_SUBPROTOCOL = "answra.remote.signaling.v1";

/** 一次性信令 ticket 只负责建立 WebSocket，不承载长期账号 token。 */
export const REMOTE_SIGNALING_TICKET_TTL_SECONDS = 60;

export const REMOTE_SIGNALING_MAX_FRAME_BYTES = 64 * 1024;

/** WebRTC DataChannel 的固定标签与子协议；浏览器 controller 必须使用同一值。 */
export const REMOTE_DATA_CHANNEL_LABEL = "answra.remote";
export const REMOTE_DATA_CHANNEL_PROTOCOL = "answra.remote.v1";

/** 一次 ticket 实际采用的 STUN 地址上限；超出部分由客户端过滤并计数，不影响连接。 */
export const REMOTE_ICE_SERVERS_MAX = 8;

/**
 * 服务端下发的 STUN 地址。只接受 `stun:`，从契约上禁止 TURN/relay 被静默启用。
 * 形如 `stun:host:3478`；端口可选，出现时必须在 1-65535。
 */
const REMOTE_STUN_URL_PATTERN = /^stun:(?:\[[0-9a-f:]+\]|[^\s:]+)(?::(\d{1,5}))?$/i;

export function isRemoteStunUrl(value: string): boolean {
  const match = REMOTE_STUN_URL_PATTERN.exec(value);
  if (match === null) return false;
  const port = match[1];
  return port === undefined || (Number(port) >= 1 && Number(port) <= 65_535);
}

export const remoteStunUrlSchema = z.string().refine(isRemoteStunUrl, "无效的 STUN 地址");
export type RemoteStunUrl = z.infer<typeof remoteStunUrlSchema>;

/**
 * 一次性信令 ticket。`iceServers` 可选且只做结构校验：未改版的服务端不返回它时按空数组处理，
 * 语义过滤（只留合法 `stun:`、去重、限长）在 `@answra/remote` 的 `selectRemoteIceServers` 完成，
 * 避免单个坏地址让整张 ticket 失败。
 */
export const remoteSignalingTicketSchema = z.strictObject({
  ticket: z.string().min(1),
  expiresAt: z.string().min(1),
  iceServers: z.array(z.string()).optional(),
});

export type RemoteSignalingTicket = z.infer<typeof remoteSignalingTicketSchema>;
