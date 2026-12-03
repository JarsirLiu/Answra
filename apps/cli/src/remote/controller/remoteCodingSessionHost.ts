/** 把 RemoteControllerConnection 适配成 CLI 现有 CodingSessionHost；TUI 不感知远程。 */
import {
  type RemoteControllerConnection,
  type RemoteControllerConnectionState,
  type RemoteControllerSession,
  RemoteOperationError,
  remoteError,
} from "@answra/remote";
import type {
  ConversationModelConfig,
  ConversationSendRequest,
  ConversationSnapshot,
  RemoteModelConfig,
} from "@answra/shared";
import type { CodingSessionHost } from "../../session/codingSession";

export interface RemoteCodingSessionHostOptions {
  connection: RemoteControllerConnection;
  /** 重连追平产生的快照；与连接自身的 snapshot 流共用同一投影入口。 */
  onSnapshot?(snapshot: ConversationSnapshot): void;
  onState?(state: RemoteControllerConnectionState): void;
  onResyncError?(error: unknown): void;
}

/**
 * 远端会话宿主：命令映射到 controller 连接，等待用 host 的 wait-queue（`queueId === turnId`）。
 * 断线不把等待当成失败：等下一次 `ready` 后重试，直到连接预算耗尽进入 `closed`。
 */
export function createRemoteCodingSessionHost({
  connection,
  onSnapshot,
  onState,
  onResyncError,
}: RemoteCodingSessionHostOptions): CodingSessionHost {
  const conversations = new Set<string>();
  let closed = false;
  let resyncing = false;
  let lastModel: RemoteModelConfig | undefined;
  let configureChain: Promise<void> = Promise.resolve();

  const unsubscribeState = connection.onState((state) => {
    onState?.(state);
    if (state === "closed") closed = true;
    if (state === "ready" && lastModel !== undefined) scheduleConfigure(lastModel);
  });
  const unsubscribeSession = connection.onSession((session) => {
    void resyncConversations(session);
  });

  function scheduleConfigure(config: RemoteModelConfig): void {
    configureChain = configureChain
      .then(() => connection.applyModel(config))
      .catch(() => undefined);
  }

  async function resyncConversations(session: RemoteControllerSession): Promise<void> {
    if (closed || resyncing) return;
    resyncing = true;
    try {
      for (const conversationId of conversations) {
        const snapshot = await session.snapshot(conversationId);
        onSnapshot?.(snapshot);
      }
    } catch (error) {
      onResyncError?.(error);
    } finally {
      resyncing = false;
    }
  }

  return {
    configure(model) {
      lastModel = toRemoteModelConfig(model);
      scheduleConfigure(lastModel);
    },
    async createConversation(conversationId) {
      await configureChain;
      const snapshot = await connection.createConversation(conversationId);
      conversations.add(conversationId);
      return snapshot;
    },
    getSnapshot(conversationId) {
      return connection.snapshot(conversationId);
    },
    async listSessions(query) {
      // host 只服务自己的 workspace，远程查询不携带本地 workspaceRoot。
      return connection.listSessions({
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        ...(query.limit === undefined ? {} : { limit: query.limit }),
      });
    },
    listSkills() {
      return connection.listSkills();
    },
    deleteSession(conversationId) {
      return connection.deleteSession(conversationId);
    },
    compactConversation(conversationId, _accessToken, options) {
      return connection.compactConversation(conversationId, options?.instructions);
    },
    async clearConversation(conversationId) {
      await configureChain;
      return connection.clearConversation(conversationId);
    },
    async send(conversationId, request, _accessToken) {
      await configureChain;
      const accepted = await connection.send(toSendCommand(conversationId, request));
      if (accepted.status === "started" || accepted.status === "steered") {
        return { turnId: accepted.turnId };
      }
      const started = await connection.waitQueueStart(conversationId, accepted.queueId);
      return { turnId: started.turnId };
    },
    async enqueue(conversationId, request, _accessToken) {
      await configureChain;
      conversations.add(conversationId);
      return connection.send(toSendCommand(conversationId, request));
    },
    waitForQueueStart(conversationId, queueId) {
      return connection.waitQueueStart(conversationId, queueId);
    },
    cancel(conversationId, turnId) {
      void connection.cancel(conversationId, turnId).catch(() => undefined);
    },
    waitForTurn(conversationId, turnId) {
      return waitForTurn(conversationId, turnId);
    },
    readFrames(conversationId, afterSeq) {
      return connection.readFrames(conversationId, afterSeq);
    },
    dispose() {
      if (closed) return;
      closed = true;
      unsubscribeState();
      unsubscribeSession();
      connection.close();
    },
  };

  async function waitForTurn(conversationId: string, turnId: string): Promise<void> {
    for (;;) {
      if (closed) throw disconnectedError();
      if (connection.state() !== "ready") {
        await waitForReady();
        continue;
      }
      try {
        await connection.waitQueue(conversationId, turnId);
        return;
      } catch (error) {
        if (!isRetryableDisconnect(error) || closed) throw error;
        await waitForReady();
      }
    }
  }

  function waitForReady(): Promise<void> {
    if (closed) return Promise.reject(disconnectedError());
    if (connection.state() === "ready") return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const unsubscribe = connection.onState((state) => {
        if (state === "ready") {
          unsubscribe();
          resolve();
        } else if (state === "closed") {
          unsubscribe();
          reject(disconnectedError());
        }
      });
    });
  }
}

function toSendCommand(
  conversationId: string,
  request: ConversationSendRequest,
): Parameters<RemoteControllerConnection["send"]>[0] {
  return {
    operation: "chat.send",
    conversationId,
    request: {
      text: request.text,
      images: request.images.map((image) => ({ name: image.name, dataUrl: image.dataUrl })),
    },
  };
}

function toRemoteModelConfig(model: ConversationModelConfig): RemoteModelConfig {
  return {
    chat: {
      baseUrl: model.chat.baseUrl,
      model: model.chat.model,
      ...(model.chat.auth === undefined ? {} : { auth: model.chat.auth }),
    },
    answer: {
      baseUrl: model.answer.baseUrl,
      model: model.answer.model,
      ...(model.answer.auth === undefined ? {} : { auth: model.answer.auth }),
    },
  };
}

function isRetryableDisconnect(error: unknown): boolean {
  return (
    error instanceof RemoteOperationError && error.code === "remote-disconnected" && error.retryable
  );
}

function disconnectedError(): RemoteOperationError {
  return new RemoteOperationError(
    remoteError("remote-disconnected", "远程连接已断开，请重新 /connect。", false),
  );
}
