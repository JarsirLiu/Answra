import type { RemoteRole, SignalingPeer } from "@answra/shared/schema";
import type { SignalingChannel } from "../ports/signalingChannel";
import type { RemoteSignalingSession } from "./remoteSignalingSession";

export const REMOTE_SIGNALING_JOIN_TIMEOUT_MS = 10_000;

export type RemoteSignalingState = "idle" | "joining" | "waiting" | "ready" | "closed";

/** 信令状态机只依赖计时器端口；Node/浏览器在组合根注入。 */
export interface RemoteSignalingTimers {
  after(delayMs: number, callback: () => void): () => void;
}

export interface RemoteSignalingSessionOptions {
  channel: SignalingChannel;
  roomId: string;
  peerId: string;
  role: RemoteRole;
  timers: RemoteSignalingTimers;
  joinTimeoutMs?: number;
}

export interface RemoteSignalingJoined {
  roomId: string;
  peerId: string;
  role: RemoteRole;
  peers: readonly SignalingPeer[];
}

/**
 * 信令交付给链路层的显式配置。由一次性 ticket 产生，随信令代际更新；
 * 连接协调器是唯一 writer，链路层只读取，不自行推演或缓存。
 */
export interface RemoteSignalingConnection {
  readonly session: RemoteSignalingSession;
  /** 服务端下发的 STUN 地址；缺省为空数组，不代表有可用的默认值。 */
  readonly iceServers: readonly string[];
  /** 被过滤掉的条目数（非法、重复或超上限）；只用于状态提示，不参与连接判断。 */
  readonly ignoredIceServers: number;
}
