/** TUI 面板契约：面板种类与 `/model`、`/provider`、`/mcp` 的窄宿主端口；不持有 store 或会话实现。 */
import type {
  ConversationSessionSummary,
  ReasoningLevel,
  ReasoningOption,
  SavedModelSummary,
  SavedModelTarget,
} from "@answra/shared";
import type { McpSnapshot } from "../../mcp/contracts";
import type { CodingSkillSummary } from "../../session/codingSession";
import type {
  ProviderFormData,
  ProviderFormRequest,
  ProviderSaveInput,
} from "./provider/providerFormModel";

export type TuiPanel =
  | "model"
  | "provider"
  | "effort"
  | "status"
  | "sessions"
  | "skills"
  | "mcp"
  | "help";

export interface ModelPickerData {
  readonly current: string;
  readonly models: readonly string[];
  readonly error?: string;
}

/** `/effort` 面板数据：候选只来自 `reasoningOptions(providerId)`，默认项由界面补。 */
export interface EffortPickerData {
  /** 当前 chat 模型 ID；面板只用于确认这次改动落在哪个模型上。 */
  readonly model: string;
  /** 当前模型实际生效的档位；`undefined` 表示默认（不发送参数）。 */
  readonly current?: ReasoningLevel;
  /** 已保存但当前厂商不支持的旧档位；只用于提示，不参与选择。 */
  readonly unsupported?: ReasoningLevel;
  readonly options: readonly ReasoningOption[];
}

/** 厂商面板数据：当前项、其它已保存配置，以及本机可查到的 Key 状态；不含 Key 本身。 */
export interface ProviderPickerData {
  readonly current?: SavedModelSummary;
  readonly saved: readonly SavedModelSummary[];
  /** 已保存 Key 的 provider；`undefined` 表示状态未知。 */
  readonly keyed?: readonly string[];
  /** 当前目标是否允许在本面板修改 Key；远程目标为 false。 */
  readonly canEditKeys: boolean;
  /** 读取 Key 状态失败时的提示；不影响切换与配置。 */
  readonly keyStatusError?: string;
  readonly error?: string;
}

export interface SessionsPanelData {
  readonly current: string;
  readonly sessions: readonly ConversationSessionSummary[];
  readonly nextCursor?: string;
  readonly error?: string;
}

export interface SkillsPanelData {
  readonly skills: readonly CodingSkillSummary[];
  readonly error?: string;
}

export interface TuiPanelHandlers {
  loadModels(): Promise<ModelPickerData>;
  selectModel(model: string): Promise<void>;
  /** `/effort` 面板：当前模型档位与该厂商支持的档位。 */
  loadEffort(): Promise<EffortPickerData>;
  selectEffort(level: ReasoningLevel | undefined): Promise<void>;
  loadProviders(): Promise<ProviderPickerData>;
  activateProvider(target: SavedModelTarget): Promise<void>;
  /** 读取某个厂商的表单初值；`saved` 会先切换，保证保存后立即生效。 */
  loadProviderForm(request: ProviderFormRequest): Promise<ProviderFormData>;
  saveProvider(input: ProviderSaveInput): Promise<void>;
  loadSessions(cursor?: string): Promise<SessionsPanelData>;
  resumeSession(conversationId: string): Promise<void>;
  deleteSession(conversationId: string): Promise<void>;
  /** 按会话停止当前回合；后台会话不影响活动视图。 */
  stopSession(conversationId: string): Promise<void>;
  loadSkills(): Promise<SkillsPanelData>;
  /** `/mcp` 列表与详情：最近一次加载快照，不重新读盘。 */
  loadMcp(): Promise<McpSnapshot>;
  reconnectMcp(target: string): Promise<McpSnapshot>;
  setMcpEnabled(serverId: string, enabled: boolean): Promise<McpSnapshot>;
  close(reason?: "saved" | "dismissed" | "status" | "resumed"): void;
}
