import { z } from "zod";

/** 远程协议的当前版本；版本不匹配时由边界直接拒绝。 */
export const REMOTE_PROTOCOL_VERSION = 1 as const;

export const remoteProtocolVersionSchema = z.literal(REMOTE_PROTOCOL_VERSION);
export const remoteRoleSchema = z.enum(["host", "controller"]);

/**
 * Host 实际可提供的远程能力；controller 只按这里声明渲染入口。
 * 枚举在领域层保持闭合，线上数组保持开放：新增值不得让旧 controller 解析失败。
 */
export const remoteCapabilitySchema = z.enum([
  "conversation",
  "coding",
  "sessions",
  "session-delete",
  "compaction",
  "skills",
  "multi-bot",
  "team",
  "handoff",
  "model-settings",
  "model-saved",
]);

/** 协议当前已知的全部能力；用于派生规则完备性与本机目标的全集。 */
export const REMOTE_CAPABILITIES: readonly RemoteCapability[] = remoteCapabilitySchema.options;

/** 解析线上能力数组时逐个收窄；未知值由调用方丢弃。 */
export function isRemoteCapability(value: string): value is RemoteCapability {
  return (REMOTE_CAPABILITIES as readonly string[]).includes(value);
}

/**
 * 解析能力数组并丢弃未知值。
 * 旧 controller 遇到新 host 只降级为“不支持该能力”，不会因 welcome 解析失败而断连。
 */
export const remoteCapabilitiesSchema = z
  .array(z.string())
  .transform((values) => values.filter(isRemoteCapability));

export type RemoteRole = z.infer<typeof remoteRoleSchema>;
export type RemoteCapability = z.infer<typeof remoteCapabilitySchema>;
