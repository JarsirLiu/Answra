/** TUI 面板动作：配置、模型与会话历史；只调用运行控制器和持久化端口。 */
import type { ModelCredentialStore } from "@answra/credentials";
import {
  CHAT_PROVIDER_CATALOG,
  type ConversationModelConfig,
  CUSTOM_CHAT_PROVIDER_ID,
  findChatProviderPreset,
} from "@answra/shared";
import type { ModelCatalog } from "../model/catalog";
import type { ModelSettings, ProviderKeyStore, SavedModelList } from "../model/ports";
import type { TuiViewStore } from "./app/viewStore";
import { assertAccessAllowed, PANEL_ACTION_ACCESS } from "./commands/access";
import type { ProviderPickerData, TuiPanelHandlers } from "./panels/panel";
import { providerLabel } from "./panels/provider/providerPresentation";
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
  /** 按厂商读写 Key；远程目标不提供。缺省表示当前目标不支持本机改 Key。 */
  readonly providerKeys?: () => ProviderKeyStore | undefined;
  readonly modelCatalog: ModelCatalog;
  readonly ensureSession: (model: ConversationModelConfig, accessToken?: string) => Promise<void>;
}

export function createTuiPanelHandlers({
  store,
  controller,
  isRemoteTarget,
  modelSettings,
  modelCredentials,
  providerKeys = () => undefined,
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
        const keys = providerKeys();
        if (keys === undefined) return { ...list, canEditKeys: false };
        const status = await readProviderKeyStatus(keys, providerIdsOf(list));
        return { ...list, canEditKeys: true, ...status };
      } catch (error) {
        return { saved: [], canEditKeys: false, error: messageOf(error) };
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
    editProviderKey: async (providerId, apiKey) => {
      const keys = providerKeys();
      if (keys === undefined) {
        throw new Error("当前目标不支持在本机修改模型 Key。");
      }
      const runController = controller();
      assertAccessAllowed(PANEL_ACTION_ACCESS.editProviderKey, runController.runtime());
      // 先确认目标是不是当前厂商，再落 Key；否则写完后读失败会留下改了一半的状态。
      const list = await modelSettings.savedModels();
      await keys.set(providerId, apiKey);
      if (list.current?.providerId === providerId) {
        // 当前厂商的 Key 改了，活动会话下一轮必须用新 token，不能等重建会话。
        runController.activeSession?.setAccessToken(apiKey.trim());
      }
      store.clearError();
      store.notify({
        key: "provider-key",
        text:
          apiKey.trim() === ""
            ? `已清除 ${providerLabel(providerId)} 的 API Key`
            : `已保存 ${providerLabel(providerId)} 的 API Key`,
        tone: apiKey.trim() === "" ? "warning" : "success",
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

/** 目录全部厂商 + 当前/已保存条目，去重；Key 状态按该集合读取。 */
function providerIdsOf(list: SavedModelList): readonly string[] {
  const ids = new Set<string>([
    CUSTOM_CHAT_PROVIDER_ID,
    ...CHAT_PROVIDER_CATALOG.map((preset) => preset.id),
  ]);
  if (list.current !== undefined) ids.add(list.current.providerId);
  for (const item of list.saved) ids.add(item.providerId);
  return [...ids];
}

/** Key 状态只做展示；凭据库不可用时给提示，但不挡住切换与配置。 */
async function readProviderKeyStatus(
  keys: ProviderKeyStore,
  providerIds: readonly string[],
): Promise<Pick<ProviderPickerData, "keyed" | "keyStatusError">> {
  try {
    const keyed: string[] = [];
    for (const providerId of providerIds) {
      if (await keys.has(providerId)) keyed.push(providerId);
    }
    return { keyed };
  } catch (error) {
    return { keyStatusError: messageOf(error) };
  }
}
