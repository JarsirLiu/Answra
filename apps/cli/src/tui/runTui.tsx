/** Ink TUI 运行器：挂载 App，驱动活动执行目标的排队发送、等待与取消。 */
import type { ModelCredentialStore } from "@answra/credentials";
import type { ConversationModelConfig, ManualCompactionResult, SessionFrame } from "@answra/shared";
import { render } from "ink";
import { createImageAttachmentReader } from "../adapters/imageAttachmentReader";
import type { ImageAttachment } from "../image/attachment";
import type { ImageAttachmentReader } from "../image/ports";
import type { McpPanelPort } from "../mcp/contracts";
import type { ModelCatalog } from "../model/catalog";
import type { ModelSettings, ProviderKeyStore } from "../model/ports";
import { reasoningStatusLabel } from "../model/reasoning";
import type { RemoteAuthPort } from "../remote/auth/remoteAuthService";
import type { CodingSession } from "../session/codingSession";
import type { OpenBrowser } from "../transport/openBrowser";
import { App } from "./app/App";
import type { TuiViewStore } from "./app/viewStore";
import { capabilityDenial } from "./commands/availability";
import { dispatchTuiCommand } from "./commands/dispatch";
import { parseTuiCommand } from "./commands/parse";
import type {
  RemoteHostHandle,
  RemoteHostInfo,
  TuiCommandDeps,
  TuiRemoteConnectInput,
  TuiRemoteConnection,
} from "./commands/ports";
import { createExitConfirmation } from "./exitConfirmation";
import { createClipboardWriter } from "./interaction/clipboard";
import { createPointerInput } from "./interaction/pointerInput";
import { createSelectionActions } from "./interaction/selectionActions";
import { TuiSelectionStore } from "./interaction/selectionStore";
import type { TuiSetupStep } from "./modelSetup";
import { createTuiPanelHandlers } from "./panelHandlers";
import type { TuiPanel } from "./panels/panel";
import type { TuiSessionFactory } from "./runController";
import { createLocalTarget } from "./targets/localTarget";
import type { TuiTarget } from "./targets/target";
import { TuiTargetController } from "./targets/targetController";

/** `/connect` 需要注入的远程目标工厂；由组合根提供，TUI 不感知协议。 */
export type TuiRemoteTargetFactory = (
  input: TuiRemoteConnectInput,
  requestCode: (label: string) => Promise<string>,
) => Promise<TuiTarget>;

/** `/exit` 的确认窗口：后台仍在运行时，第二次输入必须在这个时间内完成。 */
const EXIT_CONFIRM_MS = 5000;

export interface TuiRunOptions {
  session?: CodingSession;
  model?: string;
  createSession?: TuiSessionFactory;
  onInterrupt?: (handler: () => void) => () => void;
  store: TuiViewStore;
  modelSettings: ModelSettings;
  modelCredentials: ModelCredentialStore;
  /** 按厂商读写 Key；缺省表示当前环境不提供本机 Key 编辑。 */
  providerKeys?: ProviderKeyStore;
  modelCatalog: ModelCatalog;
  botName: string;
  workspaceRoot: string;
  altScreen: boolean;
  imageReader?: ImageAttachmentReader;
  remoteAuth?: RemoteAuthPort;
  openBrowser?: OpenBrowser;
  startRemoteHost?: () => Promise<RemoteHostHandle>;
  /** 撤销本机 host 连接码；缺省表示该环境不支持 `/remote revoke`。 */
  revokeRemoteHostKey?: (keyId: string) => Promise<void>;
  /** 本机会话的 durable 帧重读口；缺省表示该宿主不重读。 */
  readFrames?: (conversationId: string, afterSeq: number) => Promise<SessionFrame[]>;
  /** 已连线远程目标；缺省表示当前环境不支持 `/connect`。 */
  connectRemote?: TuiRemoteTargetFactory;
  /** MCP 面板动作；缺省表示当前环境未启用 MCP。 */
  mcp?: McpPanelPort;
}

export type TuiRunner = (options: TuiRunOptions) => Promise<number>;

export function createInkTuiRunner(): TuiRunner {
  return runInkTui;
}

export async function runInkTui({
  session: initialSession,
  model: initialModel,
  createSession,
  onInterrupt,
  store,
  modelSettings,
  modelCredentials,
  providerKeys,
  modelCatalog,
  botName,
  workspaceRoot,
  altScreen,
  imageReader: injectedImageReader,
  remoteAuth,
  openBrowser,
  startRemoteHost,
  revokeRemoteHostKey,
  readFrames,
  connectRemote: connectRemoteTarget,
  mcp,
}: TuiRunOptions): Promise<number> {
  const imageReader = injectedImageReader ?? createImageAttachmentReader();
  let setupStep: TuiSetupStep | undefined = initialSession === undefined ? "base-url" : undefined;
  let setupBaseUrl = "";
  let setupApiKey = "";

  if (initialSession === undefined) {
    store.setModelConfigured(false);
    store.setSetupStep(setupStep);
  } else {
    store.initialize(await initialSession.open());
    store.setModelLabel(initialModel ?? "");
    store.setReasoningLabel(reasoningStatusLabel(await modelSettings.snapshot()));
    store.setModelConfigured(true);
    store.setSetupStep(undefined);
  }

  store.setAuthAvailable(remoteAuth !== undefined);
  if (remoteAuth !== undefined) store.setAuthStatus(await remoteAuth.status());

  const sessionFactory: TuiSessionFactory =
    createSession ??
    (() => {
      throw new Error("当前 TUI 未提供会话工厂。");
    });

  const localTarget = createLocalTarget({
    store,
    createSession: sessionFactory,
    readFrames: readFrames ?? (async () => []),
    workspaceRoot,
    modelSettings,
    modelCredentials,
    ...(providerKeys === undefined ? {} : { providerKeys }),
    modelCatalog,
    ...(initialSession === undefined ? {} : { initialSession }),
  });
  const targetController = new TuiTargetController(localTarget);
  store.setFrameReader({ readFrames: (id, seq) => targetController.target.readFrames(id, seq) });

  /** 面板与命令读取活动目标的模型端口；目标可随时切换。 */
  const activeModelSettings: ModelSettings = {
    resolve: (overrides) => targetController.target.modelSettings.resolve(overrides),
    snapshot: () => targetController.target.modelSettings.snapshot(),
    addLocal: (input) => targetController.target.modelSettings.addLocal(input),
    switchChatModel: (chatModel) =>
      targetController.target.modelSettings.switchChatModel(chatModel),
    setReasoning: (level) => targetController.target.modelSettings.setReasoning(level),
    clearLocal: () => targetController.target.modelSettings.clearLocal(),
    savedModels: () => targetController.target.modelSettings.savedModels(),
    activateSaved: (target) => targetController.target.modelSettings.activateSaved(target),
  };
  const activeModelCredentials: ModelCredentialStore = {
    read: () => targetController.target.modelCredentials.read(),
    write: (apiKey) => targetController.target.modelCredentials.write(apiKey),
    clear: () => targetController.target.modelCredentials.clear(),
  };
  const activeModelCatalog: ModelCatalog = {
    list: (input) => targetController.target.modelCatalog.list(input),
  };

  let compactAbort: AbortController | undefined;
  let exitTui: (() => void) | undefined;
  let secretResolver: ((value: string) => void) | undefined;
  let activeRemoteHost: RemoteHostHandle | undefined;
  let remoteTarget: TuiTarget | undefined;
  let connecting = false;

  const submit = (text: string, images: readonly ImageAttachment[] = []): void => {
    if (secretResolver !== undefined) {
      const resolve = secretResolver;
      secretResolver = undefined;
      store.setSecretPrompt(undefined);
      resolve(text);
      return;
    }
    const invocation = parseTuiCommand(text);
    if (invocation) {
      void dispatchTuiCommand(invocation, commandDeps);
      return;
    }
    if (setupStep !== undefined) {
      void handleSetup(text);
      return;
    }
    targetController.controller.submit(text, images);
  };

  const requestSecret = (label: string): Promise<string> =>
    new Promise<string>((resolve) => {
      secretResolver = resolve;
      store.setSecretPrompt(label);
    });

  const login = async (): Promise<void> => {
    if (remoteAuth === undefined) return;
    store.notify({
      key: "login",
      text: "正在请求 Answra 登录授权……",
      tone: "info",
      priority: "high",
      timeoutMs: null,
    });
    try {
      const status = await remoteAuth.login({
        onDeviceCode: async (prompt) => {
          store.notify({
            key: "login",
            text: [
              "请在浏览器打开下面的地址完成 Answra 授权：",
              prompt.verificationUriComplete,
              `授权码：${prompt.userCode}`,
              "确认后 CLI 会自动完成登录。",
            ].join("\n"),
            tone: "info",
            priority: "high",
            timeoutMs: null,
          });
          // 打开浏览器只是便利手段；失败不影响已经展示的地址与代码
          if (openBrowser !== undefined) {
            await openBrowser(prompt.verificationUriComplete).catch(() => undefined);
          }
        },
      });
      store.setAuthStatus(status);
      store.notify({
        key: "login",
        text: `已登录 Answra 账号${status.account === null ? "。" : `：${status.account}。`}`,
        tone: "success",
        priority: "high",
      });
    } catch (error) {
      store.dismissNotification("login");
      throw error;
    }
  };

  const ensureSession = async (
    model: ConversationModelConfig,
    accessToken?: string,
  ): Promise<void> => {
    const target = targetController.target;
    if (target.controller.activeSession !== undefined) return;
    const token = accessToken === undefined ? await target.resolveAccessToken() : accessToken;
    const next = target.createSession(model, token);
    const snapshot = await next.open();
    target.controller.register(next);
    store.initialize(snapshot);
    setupStep = undefined;
    store.setSetupStep(undefined);
    store.setModelConfigured(true);
  };

  /** 命令已通过 access；面板本身不再判断运行状态。 */
  const openPanel = (panel: TuiPanel): void => {
    store.setPanel(panel);
  };

  /** Shift+↓ 的入口：与 `/sessions` 共用能力检查，不绕过 target 能力。 */
  const openSessions = (): void => {
    const denial = capabilityDenial("sessions", targetController.target.capabilities);
    if (denial !== undefined) {
      store.notify({ key: "sessions", text: denial, tone: "warning" });
      return;
    }
    store.setPanel("sessions");
  };

  const runtime = () => targetController.runtime();

  const compactConversation = async (instructions?: string): Promise<ManualCompactionResult> => {
    if (runtime().activeRunActive || store.getSnapshot().compactionActive) {
      throw new Error("上一轮尚未结束。");
    }
    const activeSession = targetController.controller.activeSession;
    if (activeSession === undefined) throw new Error("尚未配置模型。");
    const controller = new AbortController();
    compactAbort = controller;
    store.beginCompaction();
    try {
      const { result } = await activeSession.compact({
        signal: controller.signal,
        ...(instructions === undefined ? {} : { instructions }),
      });
      return result;
    } finally {
      if (compactAbort === controller) compactAbort = undefined;
      store.finishCompaction();
    }
  };

  const connectRemote = async (input: TuiRemoteConnectInput): Promise<TuiRemoteConnection> => {
    if (connectRemoteTarget === undefined) throw new Error("当前环境未配置远程连接。");
    if (remoteTarget !== undefined) {
      throw new Error("已经连接远程；先运行 /disconnect 断开。");
    }
    const current = targetController.runtime();
    if (current.runActive || current.compactionActive) {
      throw new Error("当前有运行或排队中的消息，结束后再连接远程。");
    }
    if (connecting) throw new Error("正在连接远程，请等待当前连接完成。");
    connecting = true;
    try {
      const next = await connectRemoteTarget(input, requestSecret);
      await targetController.switchTo(next);
      remoteTarget = next;
      return next.info;
    } finally {
      connecting = false;
    }
  };

  const disconnectRemote = async (): Promise<void> => {
    const target = remoteTarget;
    if (target === undefined) return;
    remoteTarget = undefined;
    await targetController.switchTo(localTarget);
    await target.dispose();
  };

  const exitConfirmation = createExitConfirmation(EXIT_CONFIRM_MS);

  /** `/exit`：后台仍有运行时先警告一次；确认后退出并中断它们。 */
  const requestExit = (): void => {
    const running = targetController.controller
      .sessions()
      .filter((session) => session.status !== "idle" || session.queued > 0).length;
    const ready = exitConfirmation.request(running, (count) =>
      store.notify({
        key: "exit",
        text: `仍有 ${count} 个会话在运行；再执行一次 /exit 退出并中断它们。`,
        tone: "warning",
      }),
    );
    if (ready) exitTui?.();
  };

  const commandDeps: TuiCommandDeps = {
    store,
    modelSettings: activeModelSettings,
    runtime,
    targetKind: () => targetController.target.kind,
    capabilities: () => targetController.target.capabilities,
    getSession: () => targetController.controller.activeSession,
    activateSession: (conversationId) => targetController.controller.activate(conversationId),
    createNewSession: () => targetController.controller.createNew(),
    deleteSession: (conversationId) => targetController.controller.delete(conversationId),
    compactConversation,
    configureSession: ensureSession,
    requestExit,
    openPanel,
    remoteAuth,
    login,
    activeRemote: () => remoteInfo(activeRemoteHost),
    startRemoteHost: async () => {
      if (activeRemoteHost !== undefined) {
        throw new Error("远程连接已经开启；连接码只在创建时显示一次。");
      }
      if (startRemoteHost === undefined) throw new Error("当前环境未配置远程连接。");
      activeRemoteHost = await startRemoteHost();
      void activeRemoteHost.done.then(
        () => {
          if (activeRemoteHost !== undefined) {
            store.notify({ key: "remote", text: "远程 host 已停止。", tone: "info" });
          }
        },
        (error: unknown) => store.fail(messageOf(error)),
      );
      return activeRemoteHost;
    },
    revokeRemoteHost: async () => {
      const host = activeRemoteHost;
      if (host === undefined) throw new Error("当前没有开启远程 host。");
      if (revokeRemoteHostKey === undefined) {
        throw new Error("当前环境不支持撤销远程连接码。");
      }
      await revokeRemoteHostKey(host.keyId);
      activeRemoteHost = undefined;
      try {
        await host.stop();
      } catch (error) {
        activeRemoteHost = host;
        throw error;
      }
    },
    connectRemote,
    disconnectRemote,
    activeRemoteTarget: () => remoteTarget?.info,
    ...(mcp === undefined ? {} : { mcp }),
  };

  const panelHandlers = createTuiPanelHandlers({
    store,
    controller: () => targetController.controller,
    isRemoteTarget: () => remoteTarget !== undefined,
    modelSettings: activeModelSettings,
    modelCredentials: activeModelCredentials,
    providerKeys: () => targetController.target.providerKeys,
    modelCatalog: activeModelCatalog,
    ...(mcp === undefined ? {} : { mcp }),
    ensureSession,
  });

  const handleSetup = async (text: string): Promise<void> => {
    if (setupStep === undefined) return;
    const value = text.trim();
    if (setupStep === "base-url") {
      if (value === "") return;
      setupBaseUrl = value;
      setupStep = "api-key";
      store.setSetupStep(setupStep);
      return;
    }
    if (setupStep === "api-key") {
      setupApiKey = value;
      setupStep = "model-id";
      store.setSetupStep(setupStep);
      return;
    }
    if (value === "") return;
    try {
      if (setupApiKey !== "") {
        try {
          await modelCredentials.write(setupApiKey);
        } catch (error) {
          store.fail(messageOf(error));
          return;
        }
      }
      const model = await modelSettings.addLocal({ baseUrl: setupBaseUrl, chatModel: value });
      const accessToken =
        setupApiKey !== ""
          ? setupApiKey
          : ((await targetController.target.resolveAccessToken()) ?? "");
      await ensureSession(model, accessToken);
      store.setModelLabel(model.chat.model);
      store.setReasoningLabel(reasoningStatusLabel(await modelSettings.snapshot()));
      store.notify({
        key: "setup",
        text: [
          `模型已配置：${model.chat.model}`,
          setupApiKey !== ""
            ? "API Key 已保存到系统凭据库。"
            : "已使用系统凭据库中的 API Key（如已保存）。",
          "现在可以输入任务开始会话。",
        ].join("\n"),
        tone: "success",
      });
    } catch (error) {
      setupStep = "base-url";
      setupBaseUrl = "";
      setupApiKey = "";
      store.setSetupStep(setupStep);
      store.fail(messageOf(error));
    }
  };

  const cancel = (): void => {
    if (compactAbort !== undefined) {
      compactAbort.abort();
      return;
    }
    targetController.controller.cancel();
  };

  const removeInterrupt = onInterrupt?.(cancel);

  const registerExit = (exit: () => void): void => {
    exitTui = exit;
  };

  const selectionStore = altScreen ? new TuiSelectionStore() : undefined;
  const clipboard = createClipboardWriter(process.stdout);
  const selectionActions =
    selectionStore === undefined ? undefined : createSelectionActions(selectionStore, clipboard);
  const pointer = altScreen ? createPointerInput(process.stdin, process.stdout) : undefined;
  const unsubscribePointer = pointer?.source.subscribe((event) =>
    selectionActions?.handlePointer(event),
  );

  try {
    const instance = render(
      <App
        botName={botName}
        onCancel={cancel}
        onClearSelection={selectionActions?.clear}
        onCopySelection={selectionActions?.copy}
        onCopyText={clipboard.write}
        onExitReady={registerExit}
        onSelectAll={selectionActions?.selectAllAndCopy}
        onPasteError={(message) => store.notify({ key: "paste", text: message, tone: "error" })}
        onOpenSessions={openSessions}
        onSubmit={submit}
        imageReader={imageReader}
        panelHandlers={panelHandlers}
        pointerSource={pointer?.source}
        selectionStore={selectionStore}
        store={store}
        workspaceRoot={workspaceRoot}
      />,
      {
        ...(pointer === undefined ? {} : { stdin: pointer.stdin }),
        alternateScreen: altScreen,
        exitOnCtrlC: false,
        incrementalRendering: true,
        kittyKeyboard: { mode: "auto", flags: ["disambiguateEscapeCodes"] },
        maxFps: 30,
        ...(selectionStore === undefined ? {} : { onRender: () => selectionStore.commitFrame() }),
      },
    );
    await instance.waitUntilExit();
  } finally {
    removeInterrupt?.();
    await activeRemoteHost?.stop();
    await remoteTarget?.dispose();
    unsubscribePointer?.();
    pointer?.dispose();
  }
  return 0;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}

function remoteInfo(host: RemoteHostHandle | undefined): RemoteHostInfo | undefined {
  if (host === undefined) return undefined;
  return host.code === undefined ? { keyId: host.keyId } : { code: host.code, keyId: host.keyId };
}
