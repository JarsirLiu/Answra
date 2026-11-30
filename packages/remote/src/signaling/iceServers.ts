/** ticket 中 STUN 地址的纯过滤层；只决定哪些地址可以进入 RtcConfig，不接触信令或网络。 */
import { isRemoteStunUrl, REMOTE_ICE_SERVERS_MAX } from "@answra/shared/schema";

export interface RemoteIceServerSelection {
  /** 通过校验并去重后的 `stun:` 地址，最多 `REMOTE_ICE_SERVERS_MAX` 条。 */
  readonly iceServers: readonly string[];
  /** 未进入 `iceServers` 的条目数：非法、重复或超出上限。 */
  readonly ignored: number;
}

/**
 * 过滤服务端下发的 STUN 地址。`turn:`、畸形 URL、重复项和超出上限的条目全部丢弃并计数，
 * 本函数不抛错：STUN 是增强项，任何一项坏数据都不能阻止后续连接。
 */
export function selectRemoteIceServers(
  raw: readonly string[] | undefined,
): RemoteIceServerSelection {
  if (raw === undefined) return { iceServers: [], ignored: 0 };

  const iceServers: string[] = [];
  let ignored = 0;
  for (const candidate of raw) {
    if (!isRemoteStunUrl(candidate) || iceServers.includes(candidate)) {
      ignored += 1;
      continue;
    }
    if (iceServers.length >= REMOTE_ICE_SERVERS_MAX) {
      ignored += 1;
      continue;
    }
    iceServers.push(candidate);
  }
  return { iceServers, ignored };
}
