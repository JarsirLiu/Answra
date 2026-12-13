/**
 * 模型设置 IPC 频道与载荷契约。
 *
 * 模型设置不再挂在对话域下：频道使用 `answra:model:*`，与语音等域平级。
 */
import type {
  ModelCatalogRequest,
  ModelCatalogView,
  ModelSettings,
  ModelSettingsView,
  SavedModelTarget,
} from "../model/contracts";

export const ModelChannels = {
  /** 读取模型来源与端点摘要（不含 API Key）。 */
  GetConfig: "answra:model:get-config",
  /** 切换模型来源并保存端点；Key 留空表示沿用已保存的值。 */
  Configure: "answra:model:configure",
  /** 切换到已保存的厂商配置；只按身份激活，不提交端点或 Key。 */
  ActivateSaved: "answra:model:activate-saved",
  /** 仅在用户点开明文时读取本机保存的 API Key。 */
  GetApiKey: "answra:model:get-api-key",
  /** 清除本地端点与 Key，恢复云端订阅。 */
  ClearConfig: "answra:model:clear-config",
  /** 从当前端点读取 `/models`，供模型 ID 下拉候选。 */
  ListModels: "answra:model:list-models",
} as const;

export interface ModelChannelMap {
  [ModelChannels.GetConfig]: {
    request: undefined;
    response: ModelSettingsView;
  };
  [ModelChannels.Configure]: {
    request: ModelSettings;
    response: ModelSettingsView;
  };
  [ModelChannels.ActivateSaved]: {
    request: SavedModelTarget;
    response: ModelSettingsView;
  };
  [ModelChannels.GetApiKey]: { request: undefined; response: { apiKey: string | null } };
  [ModelChannels.ClearConfig]: {
    request: undefined;
    response: ModelSettingsView;
  };
  [ModelChannels.ListModels]: {
    request: ModelCatalogRequest;
    response: ModelCatalogView;
  };
}
