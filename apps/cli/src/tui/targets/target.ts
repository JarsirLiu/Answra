/** TUI 执行目标：本机 coding host 或已连接的远程 host；同一时刻只有一个活动目标。 */
import type { ModelCredentialStore } from "@answra/credentials";
import type { ConversationModelConfig } from "@answra/shared";
import type { SessionFrame } from "@answra/shared/schema";
import type { ModelCatalog } from "../../model/catalog";
import type { ModelSettings } from "../../model/ports";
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
  readonly modelSettings: ModelSettings;
  readonly modelCredentials: ModelCredentialStore;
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
