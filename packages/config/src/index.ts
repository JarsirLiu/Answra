/** @answra/config：桌面与 CLI 共享的非 secret 客户端配置。 */
export { defaultClientAsrConfig, parseClientAsrConfig } from "./asr";
export {
  CLIENT_CONFIG_FILE,
  CLIENT_CONFIG_VERSION,
  type ClientAnswerConfig,
  type ClientAsrConfig,
  type ClientAsrProviderConfig,
  type ClientConfig,
  type ClientModelConfig,
  type ClientTtsConfig,
  type ClientTtsProviderConfig,
  defaultClientConfig,
  type LocalModelConfig,
} from "./contracts";
export { type LocalModelPatch, mergeLocalModel, normalizeLocalModel } from "./localModel";
export { projectMcpConfigPath, readMcpConfig, updateDisabledMcpServers } from "./mcpStore";
export {
  activateLocalModel,
  dedupeByIdentity,
  findSavedLocalModel,
  isEmptyLocalModel,
  localModelIdentity,
  localModelReasoningKey,
  modelReasoning,
  reasoningKey,
  savedModelSummary,
  withModelReasoning,
} from "./modelPresets";
export {
  type DefaultConfigDirOptions,
  MCP_CONFIG_FILE,
  MCP_PROJECT_DIR,
  resolveDefaultConfigDir,
  resolveDefaultConfigPath,
  resolveDefaultMcpConfigPath,
  sharedConfigPath,
} from "./paths";
export { readProviderOptions } from "./providerOptions";
export { normalizeBaseUrl, parseClientConfig, readClientConfig, writeClientConfig } from "./store";
export { defaultClientTtsConfig, parseClientTtsConfig } from "./tts";
export { updateClientConfig } from "./update";
