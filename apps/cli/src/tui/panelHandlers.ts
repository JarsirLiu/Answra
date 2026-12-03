/** TUI 面板动作：配置、模型与会话历史；只调用运行控制器和持久化端口。 */
import type { ModelCredentialStore } from "@answra/credentials";
import { type ConversationModelConfig, findChatProviderPreset } from "@answra/shared";
import type { ModelCatalog } from "../model/catalog";
import type { ModelSettings } from "../model/ports";
import type { TuiViewStore } from "./app/viewStore";
import { assertAccessAllowed, PANEL_ACTION_ACCESS } from "./commands/access";
import type { TuiPanelHandlers } from "./panels/panel";
import { providerLabel } from "./panels/providerPresentation";
import type { TuiRunController } from "./runController";

const SESSION_PAGE_SIZE = 20;

export interface TuiPanelHandlerOptions {
  readonly store: TuiViewStore;
  /** 活动目标的运行控制器；每次面板动作读取一次，不缓存目标。 */
  readonly controller: () => TuiRunController;
  /** 当前目标是否远程；远程模型的 Key 归 host 管理。 */
  readonly isRemoteTarget: () => boolean;
  readonly modelSettings: ModelSettings;
  readonly modelCredentials: ModelCredentialStore;
  readonly modelCatalog: ModelCatalog;
  readonly ensureSession: (model: ConversationModelConfig, accessToken?: string) => Promise<void>;
}

export function createTuiPanelHandlers({
  store,
  controller,
  isRemoteTarget,
  modelSettings,
  modelCredentials,
  modelCatalog,
  ensureSession,
}: TuiPanelHandlerOptions): TuiPanelHandlers {
  return {
    loadConfig: async () => {
      const snapshot = await modelSettings.snapshot();
      const apiKey = await modelCredentials.read();
      return {
        baseUrl: snapshot.local.baseUrl,
        chatModel: snapshot.local.chatModel,
        ...(snapshot.local.answerModel === undefined
          ? {}
          : { answerModel: snapshot.local.answerModel }),
        apiKey: apiKey ?? "",
        ...(isRemoteTarget() ? { apiKeyManagedRemotely: true } : {}),
      };
    },
    saveConfig: async (input) => {
      const runController = controller();
      assertAccessAllowed(PANEL_ACTION_ACCESS.saveConfig, runController.runtime());
      const before = await modelSettings.snapshot();
      const model = await modelSettings.addLocal({
        baseUrl: input.baseUrl,
        chatModel: input.chatModel,
        ...(input.answerModel === undefined ? {} : { answerModel: input.answerModel }),
      });
      let accessToken: string;
      if (input.apiKey.kind === "set") {
        await modelCredentials.write(input.apiKey.value);
        accessToken = input.apiKey.value;
      } else if (input.apiKey.kind === "clear") {
        await modelCredentials.clear();
        accessToken = "";
      } else {
        accessToken = (await modelCredentials.read()) ?? "";
      }
      const activeSession = runController.activeSession;
      if (activeSession === undefined) {
        await ensureSession(model, accessToken);
      } else {
        activeSession.setModel(model);
        activeSession.setAccessToken(accessToken);
      }
      store.clearError();
      store.setModelLabel(model.chat.model);
      store.setModelConfigured(true);
      store.setSetupStep(undefined);
      const changes: string[] = [];
      if (before.local.baseUrl !== input.baseUrl) {
        changes.push(`Set baseUrl to ${input.baseUrl}`);
      }
      if (before.local.chatModel !== input.chatModel) {
        changes.push(`Set chatModel to ${input.chatModel}`);
      }
      if ((before.local.answerModel ?? "") !== (input.answerModel ?? "")) {
        changes.push(`Set answerModel to ${input.answerModel ?? "(none)"}`);
      }
      if (input.apiKey.kind === "set") changes.push("Set API key");
      else if (input.apiKey.kind === "clear") changes.push("Cleared API key");
      store.notify({
        key: "model",
        text: changes.length === 0 ? "Config dialog dismissed" : changes.join("\n"),
        tone: "success",
      });
    },
    loadModels: async () => {
      const snapshot = await modelSettings.snapshot();
      const current = snapshot.local.chatModel;
      if (!snapshot.configured || snapshot.local.baseUrl.trim() === "") {
        return {
          current,
          models: [],
          error: "尚未配置模型，请先打开 /config。",
        };
      }
      try {
        const apiKey = (await modelCredentials.read()) ?? undefined;
        const models = await modelCatalog.list({
          baseUrl: snapshot.local.baseUrl,
          ...(apiKey === undefined ? {} : { apiKey }),
        });
        return { current, models };
      } catch (error) {
        return { current, models: [], error: messageOf(error) };
      }
    },
    selectModel: async (modelId) => {
      const runController = controller();
      assertAccessAllowed(PANEL_ACTION_ACCESS.selectModel, runController.runtime());
      const model = await modelSettings.switchChatModel(modelId);
      const activeSession = runController.activeSession;
      if (activeSession === undefined) {
        await ensureSession(model);
      } else {
        activeSession.setModel(model);
      }
      store.clearError();
      store.setModelLabel(model.chat.model);
      store.setModelConfigured(true);
      store.setSetupStep(undefined);
      store.notify({
        key: "model",
        text: `已切换模型：${model.chat.model}`,
        tone: "success",
      });
    },
    loadProviders: async () => {
      try {
        const list = await modelSettings.savedModels();
        return {
          ...(list.current === undefined ? {} : { current: list.current }),
          saved: list.saved,
        };
      } catch (error) {
        return { saved: [], error: messageOf(error) };
      }
    },
    activateProvider: async (target) => {
      const runController = controller();
      assertAccessAllowed(PANEL_ACTION_ACCESS.activateProvider, runController.runtime());
      const model = await modelSettings.activateSaved(target);
      // 远程 Key 留在 host：controller 不读也不传；本地切完配置后再按新 provider 读 Key。
      const accessToken = isRemoteTarget() ? undefined : ((await modelCredentials.read()) ?? "");
      const activeSession = runController.activeSession;
      if (activeSession === undefined) {
        await ensureSession(model, accessToken);
      } else {
        activeSession.setModel(model);
        if (accessToken !== undefined) activeSession.setAccessToken(accessToken);
      }
      store.clearError();
      store.setModelLabel(model.chat.model);
      store.setModelConfigured(true);
      store.setSetupStep(undefined);
      store.setPanel(undefined);
      store.notify({
        key: "model",
        text: `已切换厂商：${providerLabel(target.providerId)} · ${model.chat.model}`,
        tone: "success",
      });
      if (accessToken === "") store.openConfigWithDraft({ focus: "apiKey" });
    },
    addProviderPreset: async (providerId) => {
      const preset = findChatProviderPreset(providerId);
      // 目录预设只带端点；挂载模型由用户自己填。自定义端点连端点也要自己填。
      store.openConfigWithDraft({
        baseUrl: preset?.baseUrl ?? "",
        chatModel: "",
        answerModel: "",
        focus: preset === undefined ? "baseUrl" : "chatModel",
      });
    },
    loadSessions: async (cursor) => {
      const activeSession = controller().activeSession;
      if (activeSession === undefined) {
        return { current: "", sessions: [], error: "尚未配置模型，无法读取会话历史。" };
      }
      try {
        const page = await activeSession.listSessions({
          limit: SESSION_PAGE_SIZE,
          ...(cursor === undefined ? {} : { cursor }),
        });
        return {
          current: activeSession.currentConversationId,
          sessions: page.items,
          ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
        };
      } catch (error) {
        return {
          current: activeSession.currentConversationId,
          sessions: [],
          error: messageOf(error),
        };
      }
    },
    resumeSession: async (conversationId) => {
      const runController = controller();
      assertAccessAllowed(PANEL_ACTION_ACCESS.resumeSession, runController.runtime());
      const activeSession = runController.activeSession;
      if (activeSession === undefined) throw new Error("尚未配置模型。");
      if (conversationId === activeSession.currentConversationId) return;
      await runController.activate(conversationId);
      store.notify({
        key: "session",
        text: `已恢复会话：${conversationId}`,
        tone: "success",
      });
    },
    deleteSession: async (conversationId) => {
      const runController = controller();
      assertAccessAllowed(PANEL_ACTION_ACCESS.deleteSession, runController.runtime());
      const next = await runController.delete(conversationId);
      if (next !== undefined) store.reset(next);
      store.notify({
        key: "session",
        text: next === undefined ? `已删除会话：${conversationId}` : "已删除当前会话并新建会话。",
        tone: "success",
      });
    },
    loadSkills: async () => {
      const activeSession = controller().activeSession;
      if (activeSession === undefined) {
        return { skills: [], error: "尚未配置模型，无法读取 skill 目录。" };
      }
      try {
        return { skills: await activeSession.listSkills() };
      } catch (error) {
        return { skills: [], error: messageOf(error) };
      }
    },
    close: (reason) => {
      const panel = store.getSnapshot().panel;
      store.setPanel(undefined);
      if (
        reason === "dismissed" &&
        (panel === undefined || panel === "config" || panel === "model")
      ) {
        store.notify({ key: "model", text: "Config dialog dismissed", tone: "success" });
      }
    },
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}
