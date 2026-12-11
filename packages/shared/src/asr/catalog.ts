import type { AsrProtocol } from "./contracts";

/**
 * 一条厂商预设：只是设置页的供应商选项与表单初值，不是运行时解析源。
 *
 * 保存后配置里是具体值（`asr.provider`），所以目录改名、换默认模型或下线条目
 * 都不会改变已保存 provider 的实际行为。
 */
export interface AsrProviderPreset {
  /** 目录 id，同时作为 provider 实例 id（keychain account 后缀）。 */
  readonly id: string;
  readonly label: string;
  readonly protocol: AsrProtocol;
  readonly baseUrl: string;
  readonly model: string;
  /** 厂商控制台里创建 API Key 的页面；设置页只给一个跳转入口。 */
  readonly apiKeyUrl: string;
}

/**
 * 厂商目录：同一协议的多家厂商共用 adapter，只有端点与模型不同。
 *
 * 新增一家厂商只改这里一行；新增一种 wire 形状才需要协议 adapter。
 * 只收录已核对过端点与模型 ID 的条目；未核实的端点让用户以自定义方式填写，
 * 不把猜测值打进发布目录。
 */
export const ASR_PROVIDER_CATALOG: readonly AsrProviderPreset[] = [
  {
    id: "mimo",
    label: "MiMo ASR",
    protocol: "mimo-chat-audio",
    baseUrl: "https://api.xiaomimimo.com/v1",
    model: "mimo-v2.5-asr",
    apiKeyUrl: "https://platform.xiaomimimo.com/#/console/api-keys",
  },
  {
    id: "openai",
    label: "OpenAI",
    protocol: "openai-transcriptions",
    baseUrl: "https://api.openai.com/v1",
    model: "whisper-1",
    apiKeyUrl: "https://platform.openai.com/api-keys",
  },
  {
    id: "deepseek",
    label: "DeepSeek ASR",
    protocol: "deepseek-asr",
    baseUrl: "https://api.deepseek.com/v1",
    // 端点不接收 model 参数；该值只占位，adapter 不发送。
    model: "deepseek-asr",
    apiKeyUrl: "https://platform.deepseek.com/api_keys",
  },
];

/** 按目录 id 查预设；未命中等同「自定义」，不做猜测或降级。 */
export function findAsrProviderPreset(id: string): AsrProviderPreset | undefined {
  return ASR_PROVIDER_CATALOG.find((preset) => preset.id === id);
}
