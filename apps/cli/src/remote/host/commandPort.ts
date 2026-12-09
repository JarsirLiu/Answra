/** 把 CLI coding host 的 CodingApplication 映射为远程 HostCommandPort。 */

import type { ConversationSessionCatalog } from "@answra/agent/composition";
import { type AnyToolEntry, startCodingHost } from "@answra/agent/composition";
import type { ModelCredentialStore } from "@answra/credentials";
import {
  type HostCommandPort,
  type HostModelSettingsPort,
  RemoteOperationError,
  remoteError,
} from "@answra/remote";
import type { ConversationModelConfig } from "@answra/shared";
import type {
  ConversationSnapshot,
  LiveFrame,
  RemoteModelConfig,
  RemoteModelSettingsView,
  RemoteSessionListQuery,
  SessionFrame,
} from "@answra/shared/schema";
import { resolveCliInstructionFile } from "../../config/instructionFile";
import { resolveCliSkillRoots } from "../../config/skillRoots";
import type { ModelCatalog } from "../../model/catalog";
import type { ModelSettings } from "../../model/ports";

export interface RemoteCodingHostOptions {
  workspaceRoot: string;
  modelSettings: ModelSettings;
  /** 远端模型的 API Key 只在本进程内使用，用于枚举模型目录与会话发送。 */
  modelCredentials: ModelCredentialStore;
  modelCatalog: ModelCatalog;
  /** 每次发送前按当前 providerId 解析 Key；切换厂商后无需重启 host。 */
  resolveAccessToken: () => Promise<string>;
  /** 会话历史目录；缺省表示该 host 不提供 `/sessions`。 */
  catalog?: ConversationSessionCatalog;
  /** 宿主已连接的 MCP 工具条目；生命周期由调用方持有。 */
  mcpTools?: readonly AnyToolEntry[];
}

export interface RemoteCodingHost {
  port: HostCommandPort;
  /** 整体替换 MCP 工具条目；缺省表示该 host 不支持运行期重载。 */
  setMcpTools?(entries: readonly AnyToolEntry[]): void;
  dispose(): void;
}

export function createRemoteCodingHost({
  workspaceRoot,
  modelSettings,
  modelCredentials,
  modelCatalog,
  resolveAccessToken,
  catalog,
  mcpTools,
}: RemoteCodingHostOptions): RemoteCodingHost {
  const snapshotListeners = new Set<(snapshot: ConversationSnapshot) => void>();
  const frameListeners = new Set<(frame: SessionFrame) => void>();
  const liveFrameListeners = new Set<(frame: LiveFrame) => void>();

  const coding = startCodingHost({
    onSessionFrame: (frame) => {
      for (const listener of frameListeners) listener(frame);
    },
    onLiveFrame: (frame) => {
      for (const listener of liveFrameListeners) listener(frame);
    },
    onSnapshot: (snapshot) => {
      for (const listener of snapshotListeners) listener(snapshot);
    },
    workspaceRoot,
    globalInstructionFile: resolveCliInstructionFile(),
    skillRoots: resolveCliSkillRoots(workspaceRoot),
    ...(catalog === undefined ? {} : { catalog }),
    ...(mcpTools === undefined ? {} : { mcpTools }),
  });

  const settings = createHostModelSettings(modelSettings);
  const port: HostCommandPort = {
    /** 这是 CLI coding host：会话带工具与 coding workspace。 */
    codingHost: true,
    createConversation: async (conversationId) =>
      coding.runtime.createConversation(conversationId, await resolveAccessToken()),
    clearConversation: (conversationId) => coding.runtime.clearConversation(conversationId),
    snapshot: (conversationId) => coding.runtime.getSnapshot(conversationId),
    readFrames: (conversationId, afterSeq) =>
      coding.runtime.readFramesAfter(conversationId, afterSeq),
    async send(command) {
      if (command.operation !== "chat.send") {
        throw new RemoteOperationError(remoteError("invalid-command", "team send is unsupported"));
      }
      // 每条消息前重扫 host 自己的 skill 目录；失败保留上一份，不阻塞发送。
      await coding.refreshSkills();
      return coding.runtime.enqueue(
        command.conversationId,
        command.request,
        await resolveAccessToken(),
      );
    },
    ...(catalog === undefined
      ? {}
      : {
          listSessions: (query?: RemoteSessionListQuery) =>
            catalog.list({
              scope: "coding",
              workspaceRoot,
              ...(query?.cursor === undefined ? {} : { cursor: query.cursor }),
              ...(query?.limit === undefined ? {} : { limit: query.limit }),
            }),
          deleteSession: (conversationId: string) => coding.deleteConversation(conversationId),
        }),
    /** host 合并后的 skill 目录；只传摘要，不把正文送过 wire。 */
    listSkills: async () =>
      (await coding.listSkills()).map(({ name, description, source, directory }) => ({
        name,
        description,
        source,
        directory,
      })),
    compactConversation: async (conversationId, instructions) =>
      coding.runtime.compactConversation(conversationId, await resolveAccessToken(), {
        ...(instructions === undefined ? {} : { instructions }),
      }),
    waitQueue: (conversationId, queueId) => coding.runtime.waitForQueue(conversationId, queueId),
    waitQueueStart: (conversationId, queueId) =>
      coding.runtime.waitForQueueStart(conversationId, queueId),
    cancel: (conversationId, turnId) => coding.runtime.cancel(conversationId, turnId),
    applyModel: (config) => coding.runtime.configure(toConversationModelConfig(config)),
    /** 用 host 自己的 Key 枚举模型；controller 永远不持有远端 API Key。 */
    listModels: async () => {
      const snapshot = await modelSettings.snapshot();
      const apiKey = (await modelCredentials.read()) ?? undefined;
      return modelCatalog.list({
        baseUrl: snapshot.local.baseUrl,
        ...(apiKey === undefined ? {} : { apiKey }),
      });
    },
    settings,
    onSnapshot(listener) {
      snapshotListeners.add(listener);
      return () => snapshotListeners.delete(listener);
    },
    onFrame(listener) {
      frameListeners.add(listener);
      return () => frameListeners.delete(listener);
    },
    onLiveFrame(listener) {
      liveFrameListeners.add(listener);
      return () => liveFrameListeners.delete(listener);
    },
  };

  return {
    port,
    setMcpTools: (entries) => coding.setMcpTools(entries),
    dispose: () => coding.dispose(),
  };
}

function createHostModelSettings(modelSettings: ModelSettings): HostModelSettingsPort {
  return {
    snapshot: async () => toRemoteModelSettings(await modelSettings.snapshot()),
    async addLocal(input) {
      await modelSettings.addLocal(input);
      return toRemoteModelSettings(await modelSettings.snapshot());
    },
    async switchChatModel(chatModel) {
      await modelSettings.switchChatModel(chatModel);
      return toRemoteModelSettings(await modelSettings.snapshot());
    },
    async clearLocal() {
      await modelSettings.clearLocal();
      return toRemoteModelSettings(await modelSettings.snapshot());
    },
    saved: async () => {
      const list = await modelSettings.savedModels();
      return {
        ...(list.current === undefined ? {} : { current: list.current }),
        saved: [...list.saved],
      };
    },
    async activateSaved(target) {
      await modelSettings.activateSaved(target);
      return toRemoteModelSettings(await modelSettings.snapshot());
    },
  };
}

function toRemoteModelSettings(
  snapshot: Awaited<ReturnType<ModelSettings["snapshot"]>>,
): RemoteModelSettingsView {
  const { local } = snapshot;
  return {
    source: snapshot.source,
    baseUrl: local.baseUrl,
    chatModel: local.chatModel,
    ...(local.answerModel === undefined ? {} : { answerModel: local.answerModel }),
    configured: snapshot.configured,
  };
}

function toConversationModelConfig(config: RemoteModelConfig): ConversationModelConfig {
  return {
    chat: {
      baseUrl: config.chat.baseUrl,
      model: config.chat.model,
      ...(config.chat.auth === undefined ? {} : { auth: config.chat.auth }),
    },
    answer: {
      baseUrl: config.answer.baseUrl,
      model: config.answer.model,
      ...(config.answer.auth === undefined ? {} : { auth: config.answer.auth }),
    },
  };
}
