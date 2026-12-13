/**
 * 对话模型的厂商目录：只锁已核对的 OpenAI 兼容端点与 API Key 页面。
 *
 * 不写死模型 ID：厂商型号迭代很快，由用户在表单里自己填。
 * 保存后配置里存的是具体端点与模型，所以目录改名或下线条目不会改变已保存配置。
 */

/** 目录 id 同时用作 keychain account 后缀；自定义 provider 用这个固定值。 */
export const CUSTOM_CHAT_PROVIDER_ID = "custom";

export interface ChatProviderPreset {
  /** 目录 id，同时作为 keychain account 后缀。 */
  readonly id: string;
  readonly label: string;
  /** 已核对的 OpenAI 兼容端点。 */
  readonly baseUrl: string;
  /** 厂商控制台里创建 API Key 的页面。 */
  readonly apiKeyUrl: string;
}

export const CHAT_PROVIDER_CATALOG: readonly ChatProviderPreset[] = [
  {
    id: "nvidia",
    label: "NVIDIA NIM",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    apiKeyUrl: "https://build.nvidia.com/settings/api-keys",
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    apiKeyUrl: "https://platform.openai.com/api-keys",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    apiKeyUrl: "https://platform.deepseek.com/api_keys",
  },
  {
    id: "qwen",
    label: "通义千问",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    apiKeyUrl: "https://bailian.console.aliyun.com/?apiKey=1",
  },
  {
    id: "zhipu",
    label: "智谱 GLM",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    apiKeyUrl: "https://bigmodel.cn/usercenter/apikeys",
  },
  {
    id: "moonshot",
    label: "Moonshot Kimi",
    baseUrl: "https://api.moonshot.cn/v1",
    apiKeyUrl: "https://platform.kimi.com/console/api-keys",
  },
  {
    id: "minimax",
    label: "MiniMax",
    baseUrl: "https://api.minimax.io/v1",
    apiKeyUrl: "https://platform.minimax.io/console/keys",
  },
  {
    id: "mimo",
    label: "MiMo",
    baseUrl: "https://api.xiaomimimo.com/v1",
    apiKeyUrl: "https://platform.xiaomimimo.com/#/console/api-keys",
  },
  {
    id: "opencode",
    label: "OpenCode Go",
    // Go 订阅的 OpenAI Chat Completions 端点；请求必须带 x-opencode-session，
    // 由 `withChatProviderProfile` 按端点补齐。按量付费端点可填成自定义地址。
    baseUrl: "https://opencode.ai/inference/go/openai/v1",
    apiKeyUrl: "https://opencode.ai/console",
  },
];

/** 按目录 id 查预设；未命中等同「自定义」，不做降级猜测。 */
export function findChatProviderPreset(id: string): ChatProviderPreset | undefined {
  return CHAT_PROVIDER_CATALOG.find((preset) => preset.id === id);
}

/** 任意外来值收敛成合法 providerId：命中目录才保留，否则一律自定义。 */
export function normalizeChatProviderId(value: unknown): string {
  if (typeof value !== "string") return CUSTOM_CHAT_PROVIDER_ID;
  const id = value.trim();
  return findChatProviderPreset(id) === undefined ? CUSTOM_CHAT_PROVIDER_ID : id;
}

/** keychain account 用的 provider 标识：目录外的端点统一落到 `custom`。 */
export function chatProviderAccountId(providerId: string): string {
  return findChatProviderPreset(providerId) === undefined ? CUSTOM_CHAT_PROVIDER_ID : providerId;
}

/** 端点身份的统一形式：去空白与尾部斜杠；只做字符串归一，不校验 URL。 */
export function normalizeModelEndpoint(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

/**
 * 按端点反查目录 id：只认精确匹配（忽略尾部斜杠），不做模糊猜测。
 *
 * 表单保存只提交 baseUrl（`/provider` 的切换走已保存条目，不经这里）。靠这一条
 * 把新写的配置归到与桌面相同的 provider，Key 才会落到同一个 keychain account；
 * 目录外端点与空值一律落到 `custom`。
 */
export function inferChatProviderId(baseUrl: string): string {
  const normalized = normalizeModelEndpoint(baseUrl);
  if (normalized === "") return CUSTOM_CHAT_PROVIDER_ID;
  const preset = CHAT_PROVIDER_CATALOG.find(
    (item) => normalizeModelEndpoint(item.baseUrl) === normalized,
  );
  return preset?.id ?? CUSTOM_CHAT_PROVIDER_ID;
}
