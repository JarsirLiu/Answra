/** TUI 命令执行端口：按命令族拆窄依赖；handler 只拿到本族需要的端口，作用域由类型保证。 */
import type { AnyToolEntry } from "@answra/agent/composition";
import type {
  ConversationModelConfig,
  ConversationSnapshot,
  ManualCompactionResult,
} from "@answra/shared";
import type { RemoteCapability } from "@answra/shared/schema";
import type { McpPanelPort } from "../../mcp/contracts";
import type { ModelSettings } from "../../model/ports";
import type { RemoteAuthPort } from "../../remote/auth/remoteAuthService";
import type { CodingSession } from "../../session/codingSession";
import type { TuiViewStore } from "../app/viewStore";
import type { TuiPanel } from "../panels/panel";
import type { TuiTargetKind } from "../targets/target";
import type { TuiRuntime } from "./access";

export interface RemoteHostHandle {
  readonly code?: string;
  readonly keyId: string;
  readonly done: Promise<void>;
  /** 配置重载后同步远程 host 的工具注册表；缺省表示该 host 不支持。 */
  setMcpTools?(entries: readonly AnyToolEntry[]): void;
  stop(): Promise<void>;
}

export interface RemoteHostInfo {
  readonly code?: string;
  readonly keyId: string;
}

/** 已连接的远程 coding 目标；只描述展示与切换，不暴露连接对象。 */
export interface TuiRemoteConnection {
  readonly label: string;
  readonly workspaceRoot: string;
}

export interface TuiRemoteConnectInput {
  /** 直接粘贴的连接码；缺省读已保存凭据或内联提示输入。 */
  readonly code?: string;
  /** 忽略已保存凭据，强制重新输入连接码。 */
  readonly forceCode: boolean;
}

/** 所有命令族共享的视图写入端口。 */
export interface TuiCommandBase {
  readonly store: TuiViewStore;
}

/** 会话族：new/clear/sessions/resume/delete/compact。 */
export interface TuiSessionDeps extends TuiCommandBase {
  readonly getSession: () => CodingSession | undefined;
  /** 切换到目标会话；目标已在运行也允许，只切换视图，不取消后台 run。 */
  readonly activateSession: (conversationId: string) => Promise<void>;
  readonly createNewSession: () => Promise<void>;
  /** 删除历史会话；若删除当前会话，返回新会话快照。 */
  readonly deleteSession: (conversationId: string) => Promise<ConversationSnapshot | undefined>;
  readonly compactConversation: (instructions?: string) => Promise<ManualCompactionResult>;
  readonly openPanel: (panel: TuiPanel) => void;
}

/** 模型族：config/model。 */
export interface TuiModelDeps extends TuiCommandBase {
  readonly modelSettings: ModelSettings;
  readonly getSession: () => CodingSession | undefined;
  readonly configureSession: (model: ConversationModelConfig) => Promise<void>;
  readonly openPanel: (panel: TuiPanel) => void;
}

/** 账号族：login/logout/status；永远只作用于本机。 */
export interface TuiAccountDeps extends TuiCommandBase {
  readonly remoteAuth?: RemoteAuthPort;
  readonly login: () => Promise<void>;
  readonly openPanel: (panel: TuiPanel) => void;
}

/** host 生命周期族：remote；永远只作用于本机。 */
export interface TuiHostDeps extends TuiCommandBase {
  readonly remoteAuth?: RemoteAuthPort;
  readonly startRemoteHost?: () => Promise<RemoteHostHandle>;
  /** 撤销连接码并停止本机 host；缺省表示该环境不支持撤销。 */
  readonly revokeRemoteHost?: () => Promise<void>;
  /** 已开启的远程 host，用于 `/remote` 重新显示连接码。 */
  readonly activeRemote?: () => RemoteHostInfo | undefined;
}

/** controller 连接族：connect/disconnect。 */
export interface TuiRemoteDeps extends TuiCommandBase {
  /** 连接到另一台 CLI host；成功后活动目标切到远程。 */
  readonly connectRemote?: (input: TuiRemoteConnectInput) => Promise<TuiRemoteConnection>;
  /** 断开远程并回到本机会话；不静默回退。 */
  readonly disconnectRemote?: () => Promise<void>;
  readonly activeRemoteTarget?: () => TuiRemoteConnection | undefined;
}

/** 元命令族：help/exit。 */
export interface TuiMetaDeps extends TuiCommandBase {
  readonly openPanel: (panel: TuiPanel) => void;
  readonly requestExit: () => void;
}

/** skill 目录族：skills。 */
export interface TuiSkillDeps extends TuiCommandBase {
  readonly getSession: () => CodingSession | undefined;
  readonly openPanel: (panel: TuiPanel) => void;
}

/** MCP 族：/mcp 的查看与启停。 */
export interface TuiMcpDeps extends TuiCommandBase {
  readonly mcp?: McpPanelPort;
  readonly openPanel: (panel: TuiPanel) => void;
}

/** 组合根注入的完整端口；dispatch 用它做判定与分派，handler 只接收对应窄端口。 */
export interface TuiCommandDeps
  extends TuiSessionDeps,
    TuiModelDeps,
    TuiAccountDeps,
    TuiHostDeps,
    TuiRemoteDeps,
    TuiMetaDeps,
    TuiSkillDeps,
    TuiMcpDeps {
  /** 运行/压缩状态快照；access 策略的唯一运行时输入。 */
  readonly runtime: () => TuiRuntime;
  /** 活动目标类型；availability 策略的唯一目标输入。 */
  readonly targetKind: () => TuiTargetKind;
  /** 活动目标能力集；requires 策略的唯一能力输入。 */
  readonly capabilities: () => ReadonlySet<RemoteCapability>;
}
