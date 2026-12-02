/** 远程执行目标：握手、凭据持久化与事实流转发；连接失败不静默回退本机。 */
import type { ModelCredentialStore } from "@answra/credentials";
import {
  createRemoteCredentialRecord,
  type RemoteControllerConnectionState,
  type RemoteCredentialStore,
} from "@answra/remote";
import { type RemoteRuntimeDependencies, startRemoteController } from "@answra/remote-node";
import type { ModelCatalog } from "../../model/catalog";
import { createRemoteModelSettings } from "../../remote/controller/modelSettings";
import { createRemoteCodingSessionHost } from "../../remote/controller/remoteCodingSessionHost";
import { CodingSession } from "../../session/codingSession";
import type { TuiViewStore } from "../app/viewStore";
import { TuiRunController } from "../runController";
import type { TuiTarget, TuiTargetInfo } from "./target";

/** 远程会话不读写本机模型 Key；API Key 只留在 host 本机。 */
const REMOTE_MODEL_CREDENTIALS: ModelCredentialStore = {
  read: async () => null,
  write: async () => {
    throw new Error("远程会话不保存本机模型 Key；请在 host 本机配置。");
  },
  clear: async () => {
    throw new Error("远程会话不保存本机模型 Key；请在 host 本机配置。");
  },
};

export interface RemoteTargetOptions {
  store: TuiViewStore;
  runtime: RemoteRuntimeDependencies;
  credentials: RemoteCredentialStore;
  createConversationId(): string;
  /** 命令行直接给出的连接码；缺省读取已保存凭据。 */
  code?: string;
  /** 忽略已保存凭据，强制重新输入连接码。 */
  forceCode?: boolean;
  /** TUI 内联隐藏输入；不写 transcript、不进输入历史。 */
  requestCode(label: string): Promise<string>;
  now?(): Date;
  onStatus?(line: string): void;
}

export interface RemoteTargetConnection {
  readonly target: TuiTarget;
  readonly info: TuiTargetInfo;
}

export async function connectRemoteTarget({
  store,
  runtime,
  credentials,
  createConversationId,
  code,
  forceCode = false,
  requestCode,
  now = () => new Date(),
  onStatus,
}: RemoteTargetOptions): Promise<RemoteTargetConnection> {
  const savedAt = now();
  const record = await resolveCredential({
    credentials,
    code,
    forceCode,
    requestCode,
    now: savedAt,
    onStatus,
  });
  const expiresAt = record.expiresAt === undefined ? undefined : Date.parse(record.expiresAt);
  if (expiresAt !== undefined && Number.isFinite(expiresAt) && expiresAt <= savedAt.getTime()) {
    throw new Error("远程连接码已过期，请在 host 上重新生成。");
  }

  const handle = await startRemoteController({
    runtime,
    credential: record,
    ...(onStatus === undefined ? {} : { onStatus }),
  });
  try {
    const welcome = handle.welcome();
    if (welcome === undefined) throw new Error("远程 host 没有完成握手。");
    if (!welcome.capabilities.includes("coding")) {
      throw new Error("该 host 不是 CLI coding host，无法用于 /connect。");
    }

    const info: TuiTargetInfo = {
      label: `远程 ${welcome.hostId.slice(0, 8)}`,
      workspaceRoot: welcome.workspaceRoot,
    };
    const connection = handle.connection();
    const modelCatalog: ModelCatalog = {
      // 远端模型目录由 host 用自己的 Key 拉取；controller 不接收 baseUrl 或 apiKey。
      list: () => connection.listModels(),
    };
    const host = createRemoteCodingSessionHost({
      connection,
      onSnapshot: (snapshot) => store.applySnapshot(snapshot),
      onState: (state) => reportState(store, state),
      onResyncError: (error) => store.fail(messageOf(error)),
    });
    const unsubscribeSnapshot = connection.onSnapshot((snapshot) => store.applySnapshot(snapshot));
    const unsubscribeFrame = connection.onFrame((frame) => store.applyFrame(frame));
    const unsubscribeLive = connection.onLiveFrame((frame) => store.applyLiveFrame(frame));

    const modelSettings = createRemoteModelSettings(connection.settings());
    const createSession: TuiTarget["createSession"] = (model, accessToken, conversationId) =>
      new CodingSession({
        host,
        conversationId: conversationId ?? createConversationId(),
        createConversationId,
        model,
        accessToken: accessToken ?? "",
        workspaceRoot: info.workspaceRoot,
      });
    const resolveAccessToken = async (): Promise<string | undefined> => "";
    const controller = new TuiRunController({ store, createSession, resolveAccessToken });

    const settingsSnapshot = await modelSettings.snapshot();
    const model = await modelSettings.resolve([]);
    const session = createSession(model);
    const initialSnapshot = await session.open();
    controller.register(session);

    await persistCredential(credentials, record, store);

    let firstActivation = true;
    const target: TuiTarget = {
      kind: "remote",
      info,
      // 只认 host 显式声明过的能力；未知或缺失一律保持关闭。
      capabilities: new Set(welcome.capabilities),
      modelSettings,
      modelCredentials: REMOTE_MODEL_CREDENTIALS,
      modelCatalog,
      controller,
      createSession,
      resolveAccessToken,
      readFrames(conversationId, afterSeq) {
        return host.readFrames(conversationId, afterSeq);
      },
      async activate() {
        store.setTarget(info);
        store.setModelLabel(model.chat.model);
        store.setModelConfigured(settingsSnapshot.configured);
        store.setSetupStep(undefined);
        const snapshot = firstActivation ? initialSnapshot : await session.refresh();
        firstActivation = false;
        store.switchConversation(snapshot);
      },
      async dispose() {
        unsubscribeSnapshot();
        unsubscribeFrame();
        unsubscribeLive();
        session.close();
        host.dispose();
      },
    };

    return { target, info };
  } catch (error) {
    handle.close();
    throw error;
  }
}

async function resolveCredential({
  credentials,
  code,
  forceCode,
  requestCode,
  now,
  onStatus,
}: {
  credentials: RemoteCredentialStore;
  code: string | undefined;
  forceCode: boolean;
  requestCode: (label: string) => Promise<string>;
  now: Date;
  onStatus?: (line: string) => void;
}): Promise<ReturnType<typeof createRemoteCredentialRecord>> {
  if (code !== undefined) return createRemoteCredentialRecord(code, { savedAt: now });

  const saved = forceCode ? null : await credentials.read();
  if (saved !== null) return saved;

  onStatus?.("等待输入远程连接码。");
  const input = (await requestCode("输入远程连接码：")).trim();
  if (input === "") throw new Error("已取消输入远程连接码。");
  return createRemoteCredentialRecord(input, { savedAt: now });
}

async function persistCredential(
  credentials: RemoteCredentialStore,
  record: ReturnType<typeof createRemoteCredentialRecord>,
  store: TuiViewStore,
): Promise<void> {
  try {
    await credentials.write(record);
  } catch (error) {
    store.notify({
      key: "remote-credential",
      text: `已连接，但无法保存连接码：${messageOf(error)}`,
      tone: "warning",
    });
  }
}

function reportState(store: TuiViewStore, state: RemoteControllerConnectionState): void {
  if (state === "interrupted" || state === "reconnecting") {
    store.notify({
      key: "remote-state",
      text: "远程连接中断，正在重连；期间发送会被拒绝。",
      tone: "warning",
      timeoutMs: null,
    });
    return;
  }
  if (state === "ready") {
    store.dismissNotification("remote-state");
    return;
  }
  if (state === "closed") {
    store.notify({
      key: "remote-state",
      text: "远程连接已断开。执行 /disconnect 回到本机会话。",
      tone: "error",
      timeoutMs: null,
    });
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}
