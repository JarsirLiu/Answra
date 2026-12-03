/** 远程能力派生：声明必须来自端口实际实现了什么，不能由宿主手写常量。 */
import { REMOTE_CAPABILITIES, type RemoteCapability } from "@answra/shared/schema";
import type { HostCommandPort } from "./hostPort";

type CapabilityRule = (port: HostCommandPort) => boolean;

/**
 * 每个能力对应的派生规则。
 * 新增 `RemoteCapability` 必须同时给出规则；完备性由 `hostCapabilities.test.ts` 强制。
 */
export const HOST_CAPABILITY_RULES: ReadonlyArray<readonly [RemoteCapability, CapabilityRule]> = [
  ["conversation", (port) => port.send !== undefined],
  ["coding", (port) => port.codingHost === true],
  ["sessions", (port) => port.listSessions !== undefined],
  ["session-delete", (port) => port.deleteSession !== undefined],
  ["compaction", (port) => port.compactConversation !== undefined],
  ["skills", (port) => port.listSkills !== undefined],
  ["multi-bot", (port) => port.listBots !== undefined && port.selectBot !== undefined],
  // 协议保留值：当前没有 host 实现 team.send 或 handoff。接入时改为显式角色标记，不要放宽这里。
  ["team", () => false],
  ["handoff", () => false],
  ["model-settings", (port) => port.settings !== undefined],
  [
    "model-saved",
    (port) => port.settings?.saved !== undefined && port.settings.activateSaved !== undefined,
  ],
];

/** 能力是端口形状的函数；控制器只消费返回值，不猜命令。 */
export function hostCapabilities(port: HostCommandPort): readonly RemoteCapability[] {
  return HOST_CAPABILITY_RULES.filter(([, rule]) => rule(port)).map(([capability]) => capability);
}

/** 供完备性测试使用：返回协议已声明但没有派生规则的能力。 */
export function remoteCapabilitiesWithoutRule(): readonly RemoteCapability[] {
  const covered = new Set(HOST_CAPABILITY_RULES.map(([capability]) => capability));
  return REMOTE_CAPABILITIES.filter((capability) => !covered.has(capability));
}
