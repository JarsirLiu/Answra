/** TUI 命令执行端口：命令族共享的窄依赖；不 import Ink 组件、runTui 或面板实现。 */
import type {
  ConversationModelConfig,
  ConversationSnapshot,
  ManualCompactionResult,
} from "@answra/shared";
import type { ModelSettings } from "../../model/ports";
import type { RemoteAuthPort } from "../../remote/auth/remoteAuthService";
import type { CodingSession } from "../../session/codingSession";
import type { TuiViewStore } from "../app/viewStore";
import type { TuiPanel } from "../panels/panel";
import type { TuiRuntime } from "./access";

export interface RemoteHostHandle {
  readonly code?: string;
  readonly keyId: string;
  readonly done: Promise<void>;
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

export interface TuiCommandDeps {
  readonly store: TuiViewStore;
  readonly modelSettings: ModelSettings;
  /** 运行/压缩状态快照；access 策略的唯一运行时输入。 */
  readonly runtime: () => TuiRuntime;
  readonly getSession: () => CodingSession | undefined;
  /** 切换到目标会话；目标已在运行也允许，只切换视图，不取消后台 run。 */
  readonly activateSession: (conversationId: string) => Promise<void>;
  readonly createNewSession: () => Promise<void>;
  /** 删除历史会话；若删除当前会话，返回新会话快照。 */
  readonly deleteSession: (conversationId: string) => Promise<ConversationSnapshot | undefined>;
  readonly compactConversation: (instructions?: string) => Promise<ManualCompactionResult>;
  readonly configureSession: (model: ConversationModelConfig) => Promise<void>;
  readonly requestExit: () => void;
  readonly openPanel: (panel: TuiPanel) => void;
  readonly remoteAuth?: RemoteAuthPort;
  readonly login: () => Promise<void>;
  readonly startRemoteHost?: () => Promise<RemoteHostHandle>;
  /** 已开启的远程 host，用于 `/remote` 重新显示连接码。 */
  readonly activeRemote?: () => RemoteHostInfo | undefined;
  /** 连接到另一台 CLI host；成功后活动目标切到远程。 */
  readonly connectRemote?: (input: TuiRemoteConnectInput) => Promise<TuiRemoteConnection>;
  /** 断开远程并回到本机会话；不静默回退。 */
  readonly disconnectRemote?: () => Promise<void>;
  readonly activeRemoteTarget?: () => TuiRemoteConnection | undefined;
}

export type TuiCommandHandler = (
  args: readonly string[],
  deps: TuiCommandDeps,
) => void | Promise<void>;
