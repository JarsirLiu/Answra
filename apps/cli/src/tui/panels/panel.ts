/** TUI 面板契约：面板种类与 `/config`、`/model`、`/provider` 的窄宿主端口；不持有 store 或会话实现。 */
import type {
  ConversationSessionSummary,
  SavedModelSummary,
  SavedModelTarget,
} from "@answra/shared";
import type { CodingSkillSummary } from "../../session/codingSession";
import type { ConfigPanelData, ConfigSaveInput } from "./configForm";

export type TuiPanel = "config" | "model" | "provider" | "status" | "sessions" | "skills" | "help";

export interface ModelPickerData {
  readonly current: string;
  readonly models: readonly string[];
  readonly error?: string;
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
  loadConfig(): Promise<ConfigPanelData>;
  saveConfig(input: ConfigSaveInput): Promise<void>;
  loadModels(): Promise<ModelPickerData>;
  selectModel(model: string): Promise<void>;
  loadProviders(): Promise<ProviderPickerData>;
  activateProvider(target: SavedModelTarget): Promise<void>;
  addProviderPreset(providerId: string): Promise<void>;
  editProviderKey(providerId: string, apiKey: string): Promise<void>;
  loadSessions(cursor?: string): Promise<SessionsPanelData>;
  resumeSession(conversationId: string): Promise<void>;
  deleteSession(conversationId: string): Promise<void>;
  loadSkills(): Promise<SkillsPanelData>;
  close(reason?: "saved" | "dismissed" | "status" | "resumed"): void;
}
