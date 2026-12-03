/** TUI 执行目标：本机 coding host 或已连接的远程 host；同一时刻只有一个活动目标。 */
import type { ModelCredentialStore } from "@answra/credentials";
import type { ConversationModelConfig } from "@answra/shared";
import type { RemoteCapability, SessionFrame } from "@answra/shared/schema";
import type { ModelCatalog } from "../../model/catalog";
import type { ModelSettings, ProviderKeyStore } from "../../model/ports";
import type { CodingSession } from "../../session/codingSession";
import type { TuiRunController } from "../runController";

export type TuiTargetKind = "local" | "remote";

/** 目标在状态行与通知里的展示信息；远程目标使用 host 上报的 workspace。 */
export interface TuiTargetInfo {
  readonly label: string;
  readonly workspaceRoot: string;
}

export interface TuiTarget {
  readonly kind: TuiTargetKind;
  readonly info: TuiTargetInfo;
  /** 目标实际能执行的能力；本机返回协议全集，远程来自 host welcome。 */
  readonly capabilities: ReadonlySet<RemoteCapability>;
  readonly modelSettings: ModelSettings;
  readonly modelCredentials: ModelCredentialStore;
  /** 按厂商读写本机 Key；远程目标的 Key 归 host，不提供。 */
  readonly providerKeys?: ProviderKeyStore;
  readonly modelCatalog: ModelCatalog;
  readonly controller: TuiRunController;
  createSession(
    model: ConversationModelConfig,
    accessToken?: string,
    conversationId?: string,
  ): CodingSession;
  resolveAccessToken(): Promise<string | undefined>;
  readFrames(conversationId: string, afterSeq: number): Promise<SessionFrame[]>;
  /** 切到该目标：读取当前会话快照并投影；没有会话时清空视图。 */
  activate(): Promise<void>;
  dispose(): Promise<void>;
}
