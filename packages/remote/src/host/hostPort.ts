import type {
  ConversationQueueCompletion,
  ConversationSendResult,
  ManualCompactionResult,
} from "@answra/shared";
import type {
  BotSummary,
  ConversationSessionPage,
  ConversationSnapshot,
  LiveFrame,
  RemoteConversationSelection,
  RemoteLocalModelInput,
  RemoteModelConfig,
  RemoteModelSettingsView,
  RemoteSavedModelList,
  RemoteSavedModelTarget,
  RemoteSendCommand,
  RemoteSessionListQuery,
  RemoteSkillSummary,
  SessionFrame,
} from "@answra/shared/schema";
import type { Unsubscribe } from "../ports/subscription";

/** Host 本地模型设置端口；只处理非 secret 字段，API key 由 host 自己保留。 */
export interface HostModelSettingsPort {
  snapshot(): Promise<RemoteModelSettingsView>;
  addLocal(input: RemoteLocalModelInput): Promise<RemoteModelSettingsView>;
  switchChatModel(chatModel: string): Promise<RemoteModelSettingsView>;
  clearLocal(): Promise<RemoteModelSettingsView>;
  /** 当前项与已保存厂商；缺省表示该 host 不支持 `/provider` 切换。 */
  saved?(): Promise<RemoteSavedModelList>;
  /** 切换到已保存条目；缺省表示该 host 不支持 `/provider` 切换。 */
  activateSaved?(target: RemoteSavedModelTarget): Promise<RemoteModelSettingsView>;
}

/**
 * 远程 host 的命令门面：各宿主用本地 Agent 应用适配（CLI CodingApplication、桌面 AgentService）。
 * 端口不持有传输、不接收 accessToken，也不复制 Agent 领域逻辑。
 * 能力不在这里手写：由 `hostCapabilities(port)` 按实际实现推导。
 */
export interface HostCommandPort {
  /** 产品角色：能承接 CLI coding 会话。角色无法从方法签名推导，必须显式声明。 */
  readonly codingHost?: boolean;
  createConversation(
    conversationId: string,
    selection?: RemoteConversationSelection,
  ): Promise<ConversationSnapshot>;
  clearConversation(conversationId: string): Promise<ConversationSnapshot>;
  snapshot(conversationId: string): Promise<ConversationSnapshot>;
  readFrames(conversationId: string, afterSeq: number): Promise<SessionFrame[]>;
  listSessions?(query?: RemoteSessionListQuery): Promise<ConversationSessionPage>;
  /** 删除 host 上的历史会话；缺省表示该 host 不支持删除。 */
  deleteSession?(conversationId: string): Promise<void>;
  /** 用 host 的模型与上下文压缩会话；缺省表示该 host 不支持手动压缩。 */
  compactConversation?(
    conversationId: string,
    instructions?: string,
  ): Promise<{ result: ManualCompactionResult; snapshot: ConversationSnapshot }>;
  /** host 合并后的 skill 目录；缺省表示该 host 不提供目录。 */
  listSkills?(): Promise<readonly RemoteSkillSummary[]>;
  send(command: RemoteSendCommand): Promise<ConversationSendResult>;
  waitQueueStart(
    conversationId: string,
    queueId: string,
  ): Promise<{ queueId: string; turnId: string; snapshot: ConversationSnapshot }>;
  waitQueue(conversationId: string, queueId: string): Promise<ConversationQueueCompletion>;
  cancel(conversationId: string, turnId: string): void;
  /** 用 host 自己的模型 Key 枚举远端可用模型；缺省表示该 host 不提供模型目录。 */
  listModels?(): Promise<readonly string[]>;
  listBots?(): Promise<BotSummary[]>;
  selectBot?(conversationId: string, botId: string): Promise<void>;
  /** 把已选模型应用到 host 运行时；缺省表示该 host 不支持模型设置。 */
  applyModel?(config: RemoteModelConfig): void;
  /** 模型设置端口；缺省表示该 host 不提供模型设置，不得用抛错 stub 冒充。 */
  settings?: HostModelSettingsPort;
  onSnapshot(listener: (snapshot: ConversationSnapshot) => void): Unsubscribe;
  /** 可重放的 durable 事实帧；controller 按 `seq` 折叠。 */
  onFrame(listener: (frame: SessionFrame) => void): Unsubscribe;
  /** 瞬时增量帧；允许丢失，不参与重放。 */
  onLiveFrame(listener: (frame: LiveFrame) => void): Unsubscribe;
}
