/**
 * ASR 设置频道：读写设置与显式 reveal Key 都走 invoke。
 *
 * 明文 Key 只在 desktop main 内存中出现；renderer 默认只拿到 `hasApiKey`。
 * 转录走 agent worker，不经过 renderer。
 */
import type { AsrSettingsPatch, AsrSettingsView } from "../asr";

export const AsrChannels = {
  /** 读取 ASR 设置摘要（不含任何 Key 明文）。 */
  GetSettings: "answra:asr:get-settings",
  /** 保存设置，返回归一化后的摘要。 */
  SaveSettings: "answra:asr:save-settings",
  /** 仅在设置页需要明文时读取某个 provider 的 Key。 */
  RevealApiKey: "answra:asr:reveal-api-key",
} as const;

export interface AsrChannelMap {
  [AsrChannels.GetSettings]: { request: undefined; response: AsrSettingsView };
  [AsrChannels.SaveSettings]: { request: AsrSettingsPatch; response: AsrSettingsView };
  [AsrChannels.RevealApiKey]: {
    request: { providerId: string };
    response: { apiKey: string | null };
  };
}
