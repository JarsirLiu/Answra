/** TUI 面板动作：厂商、模型与会话历史；只调用运行控制器和持久化端口。 */
import type { ModelCredentialStore } from "@answra/credentials";
import {
  CHAT_PROVIDER_CATALOG,
  type ConversationModelConfig,
  CUSTOM_CHAT_PROVIDER_ID,
  findChatProviderPreset,
  inferChatProviderId,
  reasoningLabel,
  reasoningOptions,
} from "@answra/shared";
import type { McpPanelPort } from "../mcp/contracts";
import type { ModelCatalog } from "../model/catalog";
import type { ModelSettings, ProviderKeyStore, SavedModelList } from "../model/ports";
import { effectiveReasoning, reasoningProviderId, reasoningStatusLabel } from "../model/reasoning";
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
  /** MCP 面板端口；缺省表示当前环境未启用 MCP。 */
  readonly mcp?: McpPanelPort;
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
  mcp,
  ensureSession,
}: TuiPanelHandlerOptions): TuiPanelHandlers {
  /** 把已生效的模型接到活动会话，并同步状态行；切换与编辑共用。 */
  const applyModelToSession = async (
    model: ConversationModelConfig,
    accessToken: string | undefined,
  ): Promise<void> => {
    const runController = controller();
    const activeSession = runController.activeSession;
    if (activeSession === undefined) {
      await ensureSession(model, accessToken);
    } else {
      activeSession.setModel(model);
      if (accessToken !== undefined) activeSession.setAccessToken(accessToken);
    }
    store.setModelLabel(model.chat.model);
    store.setModelConfigured(true);
    // 档位按模型存：每次切换都要按目标模型重新读，不能沿用上一个模型的展示值。
    const status = await modelSettings.snapshot();
    const level = effectiveReasoning(status);
    store.setReasoningLabel(reasoningStatusLabel(status));
    store.setSetupStep(undefined);
    // 只有「该模型确实存了档位、但当前厂商不认」才是兼容性提示；
    // 新模型本来就没设置不算异常，不能误报成厂商不支持。
    if (status.reasoning !== undefined && level === undefined) {
      store.notify({
        key: "reasoning",
        text: "该模型保存的推理强度不被当前厂商支持，已按默认处理（不发送参数）。",
        tone: "warning",
      });
    }
  };

  return {
    loadProviderForm: async (request) => {
      let providerId: string;
      let prefilledKey: string | undefined;
      if (request.kind === "saved") {
        const runController = controller();
        assertAccessAllowed(PANEL_ACTION_ACCESS.activateProvider, runController.runtime());
        const model = await modelSettings.activateSaved(request.target);
        // 编辑已保存项即切换：保存后立即生效，取消编辑也保持该厂商。
        const accessToken = isRemoteTarget() ? undefined : ((await modelCredentials.read()) ?? "");
        await applyModelToSession(model, accessToken);
        providerId = request.target.providerId;
        prefilledKey = accessToken;
      } else if (request.kind === "current") {
        const list = await modelSettings.savedModels();
        const snapshot = await modelSettings.snapshot();
        providerId = list.current?.providerId ?? inferChatProviderId(snapshot.local.baseUrl);
      } else {
        providerId = request.providerId;
      }

      const preset = findChatProviderPreset(providerId);
      const keys = providerKeys();
      const canEditKey = !isRemoteTarget() && keys !== undefined;
      if (request.kind === "new") {
        const hasKey = keys === undefined ? false : await keys.has(providerId);
        return {
          providerId,
          label: providerLabel(providerId),
          baseUrl: preset?.baseUrl ?? "",
          chatModel: "",
          apiKey: "",
          hasKey,
          canEditKey,
        };
      }

      const snapshot = await modelSettings.snapshot();
      const apiKey = canEditKey ? (prefilledKey ?? (await modelCredentials.read()) ?? "") : "";
      const hasKey = keys === undefined ? false : await keys.has(providerId);
      return {
        providerId,
        label: providerLabel(providerId),
        baseUrl: preset?.baseUrl ?? snapshot.local.baseUrl,
        chatModel: snapshot.local.chatModel,
        ...(snapshot.local.answerModel === undefined
          ? {}
          : { answerModel: snapshot.local.answerModel }),
        apiKey,
        hasKey,
        canEditKey,
        ...(canEditKey ? {} : { apiKeyManagedRemotely: true }),
      };
    },
    saveProvider: async (input) => {
      const runController = controller();
      assertAccessAllowed(PANEL_ACTION_ACCESS.saveProvider, runController.runtime());
      const preset = findChatProviderPreset(input.providerId);
      if (preset !== undefined && input.baseUrl !== preset.baseUrl) {
        throw new Error(`${preset.label} 的端点由厂商决定，不能修改。`);
      }
      const baseUrl = preset?.baseUrl ?? input.baseUrl.trim();
      if (input.providerId === CUSTOM_CHAT_PROVIDER_ID) {
        const matched = CHAT_PROVIDER_CATALOG.find(
          (item) => normalizeEndpoint(item.baseUrl) === normalizeEndpoint(baseUrl),
        );
        if (matched !== undefined) {
          throw new Error(`该端点属于 ${matched.label}，请直接选择该厂商。`);
        }
      }
      if (baseUrl === "") throw new Error("请填写 Base URL。");

      let accessToken: string | undefined;
      if (input.apiKey.kind !== "keep") {
        const keys = providerKeys();
        if (keys === undefined) throw new Error("当前目标不支持在本机修改模型 Key。");
        const value = input.apiKey.kind === "clear" ? "" : input.apiKey.value;
        await keys.set(input.providerId, value);
        accessToken = value;
      }

      const model = await modelSettings.addLocal({
        baseUrl,
        chatModel: input.chatModel,
        ...(input.answerModel === undefined ? {} : { answerModel: input.answerModel }),
      });
      if (accessToken === undefined && !isRemoteTarget()) {
        accessToken = (await modelCredentials.read()) ?? "";
      }
      await applyModelToSession(model, accessToken);
      store.clearError();
      store.notify({
        key: "model",
        text: `已保存厂商配置：${providerLabel(input.providerId)} · ${model.chat.model}`,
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
          error: "尚未配置模型，请先打开 /provider。",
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
      await applyModelToSession(model, undefined);
      store.clearError();
      store.notify({
        key: "model",
        text: `已切换模型：${model.chat.model}`,
        tone: "success",
      });
    },
    loadEffort: async () => {
      const snapshot = await modelSettings.snapshot();
      if (!snapshot.configured) throw new Error("尚未配置本地模型，请先打开 /provider。");
      const current = effectiveReasoning(snapshot);
      return {
        model: snapshot.local.chatModel,
        ...(current === undefined ? {} : { current }),
        ...(snapshot.reasoning !== undefined && current === undefined
          ? { unsupported: snapshot.reasoning }
          : {}),
        options: reasoningOptions(reasoningProviderId(snapshot.local)),
      };
    },
    selectEffort: async (level) => {
      const runController = controller();
      assertAccessAllowed(PANEL_ACTION_ACCESS.setReasoning, runController.runtime());
      const model = await modelSettings.setReasoning(level);
      await applyModelToSession(model, undefined);
      store.clearError();
      store.notify({
        key: "reasoning",
        text:
          level === undefined
            ? "推理强度已恢复为厂商默认（不发送参数）。"
            : `推理强度已设为：${reasoningLabel(level)}（${level}）。`,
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
      await applyModelToSession(model, accessToken);
      store.clearError();
      store.setPanel(undefined);
      const missingKey = !isRemoteTarget() && accessToken === "";
      store.notify({
        key: "model",
        text: missingKey
          ? `已切换厂商：${providerLabel(target.providerId)} · ${model.chat.model}\n该厂商还没有 API Key，运行 /provider 按 e 配置。`
          : `已切换厂商：${providerLabel(target.providerId)} · ${model.chat.model}`,
        tone: missingKey ? "warning" : "success",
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
    stopSession: async (conversationId) => {
      if (!controller().cancelSession(conversationId)) {
        throw new Error(`会话 ${conversationId} 当前没有可停止的回合。`);
      }
    },
    loadSkills: async () => {
      const activeSession = controller().activeSession;
      if (activeSession === undefined) {
        return { skills: [], error: "尚未配置模型，无法读取 skill 目录。" };
      }
      try {
        await activeSession.refreshSkills?.();
        return { skills: await activeSession.listSkills() };
      } catch (error) {
        return { skills: [], error: messageOf(error) };
      }
    },
    loadMcp: async () => {
      if (mcp === undefined) throw new Error("当前环境未启用 MCP");
      return mcp.snapshot();
    },
    reconnectMcp: async (target) => {
      if (mcp === undefined) throw new Error("当前环境未启用 MCP");
      return mcp.reconnect(target);
    },
    setMcpEnabled: async (serverId, enabled) => {
      if (mcp === undefined) throw new Error("当前环境未启用 MCP");
      return mcp.setEnabled(serverId, enabled);
    },
    close: (reason) => {
      const panel = store.getSnapshot().panel;
      store.setPanel(undefined);
      if (reason === "dismissed" && (panel === undefined || panel === "model")) {
        store.notify({ key: "model", text: "Config dialog dismissed", tone: "success" });
      }
    },
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}

/** 端点比较忽略尾部斜杠，和厂商反查规则一致。 */
function normalizeEndpoint(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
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
