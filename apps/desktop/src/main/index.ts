import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { sharedConfigPath } from "@answra/config";
import {
  emptyInterviewProfileSeed,
  type InterviewProfileSeed,
  type PetAction,
  type ReleaseManifest,
} from "@answra/shared";
import { app, type BrowserWindow, Menu, shell } from "electron";
import { AgentService } from "./agent/agentService";
import { createAmbientThemeController } from "./ambient";
import { registerAsrIpc } from "./asr/asrIpc";
import { AsrSettingsStore } from "./asr/asrSettingsStore";
import { registerAuthIpc } from "./auth/authIpc";
import { AuthService } from "./auth/authService";
import { deepLinkCallbackChannel, loopbackCallbackChannel } from "./auth/callbackChannel";
import { resolveCloudEndpoints } from "./auth/config";
import { FileAuthCredentialStore } from "./auth/credentialStore";
import { resolveDeviceDescriptor } from "./auth/deviceInfo";
import { registerAuthLifecycle } from "./auth/lifecycle";
import { FilePendingAuthStore } from "./auth/pendingAuthStore";
import {
  registerBrowserShortcut,
  unregisterBrowserShortcut,
} from "./browser/activation/browserActivation";
import { registerBrowserIpc } from "./browser/ipc/browserIpc";
import { registerCaptureIpc } from "./capture/captureIpc";
import { configureChromiumCompatibility } from "./chromiumCompatibility";
import { createComputerService } from "./computer";
import { createComputerOverlay } from "./computer/computerOverlay";
import { registerConnectionIpc } from "./connection/connectionIpc";
import { registerConversationIpc } from "./conversation/conversationIpc";
import { isLocalModelAvailable, ModelRouter } from "./conversation/modelRouter";
import {
  ModelSettingsStore,
  modelSettingsFilePath,
  modelSettingsSecretPath,
} from "./conversation/modelSettings";
import { registerConversationSessionIpc } from "./conversation/sessionIpc";
import { loadDevDotEnv } from "./devEnv";
import { registerAmbientIpc } from "./ipc/ambientIpc";
import { registerWindowIpc } from "./ipc/windowIpc";
import { activateMainWindow } from "./mainWindowActivation";
import { registerModelIpc } from "./model/modelIpc";
import { registerPetIpc } from "./pet/petIpc";
import { createPetTray } from "./pet/petTray";
import { DesktopRemoteHostService } from "./remote/host/desktopRemoteHostService";
import { registerRemoteHostIpc } from "./remote/remoteIpc";
import { registerSurfaceIpc } from "./surface/surfaceIpc";
import { registerTtsIpc } from "./tts/ttsIpc";
import { TtsService } from "./tts/ttsService";
import { TtsSettingsStore } from "./tts/ttsSettingsStore";
import { applyPendingUpdateOnLaunch } from "./updater/applyPendingUpdate";
import { createMacSwapInstaller } from "./updater/macUpdateSwap";
import { createUpdateController } from "./updater/updateController";
import { registerUpdateIpc } from "./updater/updateIpc";
import { applyUserShellEnv } from "./userShellEnv";
import {
  createMainWindow,
  executeBrowserCommand,
  forwardPetAction,
  getPetSettings,
  getWindow,
  onPetSettingsChanged,
  prepareWindowCaptureProtection,
  prepareWindowToShow,
  registerWindowSurface,
  sendAuthStatus,
  sendTtsAudio,
  sendTtsFailed,
  sendTtsStopped,
  setPetEnabled,
} from "./window";
import { registerWorkspaceSchemePrivileges } from "./workspace/scheme";

// 必须在 app ready 前配置，避免 Chromium 先按 HDR 10-bit 输出初始化采集链。
configureChromiumCompatibility({ app });
// 自定义 scheme 权限同样必须在 ready 前声明。
if (__ANSWRA_FEATURE_WORKSPACE__) registerWorkspaceSchemePrivileges();

// 打包版不读 .env；开发态在解析云端地址前注入仓库根 .env（不覆盖已有环境变量）。
if (!app.isPackaged) {
  const loaded = loadDevDotEnv(process.env, { cwd: process.cwd() });
  if (loaded.appliedKeys.length > 0) {
    console.log("[dev-env] applied keys:", loaded.appliedKeys.join(", "));
  }
}

// 启动时把用户登录 shell 的 PATH 等环境注入主进程，供 Agent utility process 继承。
// Windows 跳过：shell 工具直接使用 powershell.exe，不经过 POSIX 登录 shell。
const userShellEnv = applyUserShellEnv(process.env);
if (userShellEnv.status === "loaded") {
  console.log(
    `[shell-env] loaded ${Object.keys(userShellEnv.variables).length} vars via ${userShellEnv.source} shell: ${userShellEnv.shell}`,
  );
} else if (userShellEnv.reason !== "windows") {
  console.warn(`[shell-env] not applied: ${userShellEnv.reason}`);
}

let ambientController: ReturnType<typeof createAmbientThemeController> | undefined;
let stopInterview: () => Promise<void> = async () => undefined;
let disposeInterview: () => void = () => undefined;
let disposeInterviewOnboarding: () => void = () => undefined;
let bindInterviewWindow: (window: BrowserWindow) => void = () => undefined;
let getWorkspaceRoot: () => string | null = () => null;
let readInterviewProfileSeed: () => Promise<InterviewProfileSeed> = async () =>
  emptyInterviewProfileSeed();
let isInterviewProfileReady: () => Promise<boolean> = async () => true;
let disposeWorkspace: (() => void) | undefined;
let petTray: ReturnType<typeof createPetTray> | undefined;
let disposePetSettings: (() => void) | undefined;
let updateController: ReturnType<typeof createUpdateController> | undefined;
let disposeUpdateIpc: (() => void) | undefined;
let disposeTtsIpc: (() => void) | undefined;
let disposeAsrIpc: (() => void) | undefined;
let quitting = false;
let quitComplete = false;
let quitShutdown: Promise<void> | undefined;
const configDir = app.getPath("userData");
const releaseManifest = JSON.parse(__ANSWRA_RELEASE_MANIFEST__) as ReleaseManifest;
const answraDataRoot = join(app.getPath("appData"), "Answra");
// 面试记忆是用户可见数据，不能依赖 Electron 由 package name 派生的 userData 目录名。
const interviewDataRoot = join(answraDataRoot, "interview");
mkdirSync(interviewDataRoot, { recursive: true });

const cloudEndpoints = resolveCloudEndpoints(process.env, { isPackaged: app.isPackaged });
let remoteAuthStatusHandler: ((signedIn: boolean) => void) | undefined;
const authService = new AuthService({
  endpoints: cloudEndpoints,
  device: () => resolveDeviceDescriptor(configDir),
  credentials: new FileAuthCredentialStore(configDir),
  pendingStore: new FilePendingAuthStore(configDir),
  openExternal: (url) => shell.openExternal(url),
  // 打包版只认深链；开发态用环回回调，避免 dev 进程的协议注册体验问题。
  callbackChannel: app.isPackaged ? deepLinkCallbackChannel : loopbackCallbackChannel,
  onStatus: (status) => {
    sendAuthStatus(status);
    remoteAuthStatusHandler?.(status.signedIn);
  },
});

// 模型调用的端点与令牌都来自登录态：这里传惰性闭包，登录/刷新后自动生效，无需重启。
const modelSettings = new ModelSettingsStore({
  configPath: sharedConfigPath(answraDataRoot),
  legacyPath: modelSettingsFilePath(configDir),
  secretPath: modelSettingsSecretPath(configDir),
});
const ttsSettings = new TtsSettingsStore({
  configPath: sharedConfigPath(answraDataRoot),
  log: (message, error) => console.warn(message, error),
});
const asrSettings = new AsrSettingsStore({
  configPath: sharedConfigPath(answraDataRoot),
  log: (message, error) => console.warn(message, error),
});
const ttsService = new TtsService({
  settings: ttsSettings,
  emit: {
    audio: sendTtsAudio,
    stopped: sendTtsStopped,
    failed: sendTtsFailed,
  },
  log: (message, error) => console.warn(message, error),
});
const modelRouter = new ModelRouter({
  store: modelSettings,
  localAvailable: isLocalModelAvailable(app.isPackaged, releaseManifest.features),
  clientUserAgent: `Answra/${app.getVersion()}`,
  cloud: {
    modelConfig: () => authService.getDesktopModelConfig(),
    hasSession: () => authService.hasSession(),
    accessToken: (options) =>
      options?.forceRefresh ? authService.refreshAccessToken() : authService.getAccessToken(),
  },
});
const computerOverlay = createComputerOverlay({
  registerWindowSurface,
  prepareCaptureProtection: prepareWindowCaptureProtection,
  prepareWindowToShow,
});
// 桌面操控只在含 chat 的 Windows 完整 Profile 上启用；服务持有进程级 FIFO 队列与输入释放状态。
const computerService =
  __ANSWRA_FEATURE_CHAT__ && process.platform === "win32"
    ? createComputerService({ guideOverlay: computerOverlay })
    : undefined;
const agentService = new AgentService({
  resolveModel: (options) => modelRouter.resolve(options),
  resolveModelIfReady: () => modelRouter.resolveIfReady(),
  getWorkspaceRoot: () => getWorkspaceRoot(),
  getInterviewDataRoot: () => interviewDataRoot,
  readInterviewProfileSeed: () => readInterviewProfileSeed(),
  isInterviewProfileReady: () => isInterviewProfileReady(),
  stopSpeaking: (conversationId) => ttsService.stop({ conversationId }),
  resolveTranscription: () => asrSettings.resolveTranscription(),
  executeBrowserCommand: (command) => executeBrowserCommand(command),
  ...(computerService
    ? { executeComputerCommand: computerService.execute.bind(computerService) }
    : {}),
  log: (message, error) => console.warn(message, error),
});
agentService.onConnectionState((state) => {
  if (state.status !== "connected") computerOverlay.clear();
});
// 只有演练领域会发朗读意图；合成与播放都留在宿主，agent 不持凭证。
agentService.onTtsSpeak((intent) => {
  void ttsService.handleIntent(intent);
});
// 开口打断按会话停：文字已收口的回复也必须在合成/播放层停住。
agentService.onTtsStop((conversationId) => {
  ttsService.stop({ conversationId });
});
const remoteHostService = new DesktopRemoteHostService({
  configDir,
  apiBaseUrl: cloudEndpoints.apiBaseUrl,
  getAccessToken: () => authService.getAccessToken(),
  getWorkspaceRoot: () => getWorkspaceRoot(),
  agent: agentService,
  log: (message, error) => console.warn(message, error),
});
remoteAuthStatusHandler = (signedIn) => {
  void remoteHostService.onAuthStatus(signedIn);
};

// 授权回跳可能早于服务就绪（冷启动走深链）：先排队，等 restore 载入待处理登录后再消费。
const queuedAuthUrls: string[] = [];
let authReady = false;
function routeAuthCallback(url: string): void {
  if (authReady) {
    void authService.handleCallbackUrl(url);
    return;
  }
  queuedAuthUrls.push(url);
}
function flushAuthUrls(): void {
  authReady = true;
  for (const url of queuedAuthUrls.splice(0)) void authService.handleCallbackUrl(url);
}

// 单实例锁：第二个实例只负责把深链 argv 转发给已运行的实例。
// Windows 任务栏分组/通知按 AppUserModelID 识别，须与 electron-builder 的 appId 一致。
app.setAppUserModelId("dev.answra.desktop");
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  registerAuthLifecycle({
    onCallbackUrl: (url) => routeAuthCallback(url),
    onSecondInstance: () => activateOrCreateMainWindow(),
  });

  app.whenReady().then(async () => {
    // 浏览器是有框普通窗口，Electron 默认菜单会在它上面露出 File/Edit/... 一整条，
    // 不像浏览器；浮窗本来也不需要应用菜单，统一关掉。
    Menu.setApplicationMenu(null);
    // 上次下载好的更新在启动时安装：此时系统稳定，不会撞上“关闭后立刻关机”的窗口。
    if (
      app.isPackaged &&
      applyPendingUpdateOnLaunch({
        configDir,
        currentVersion: app.getVersion(),
        quit: () => app.quit(),
      })
    ) {
      return;
    }
    // 读盘依赖 safeStorage 就绪；放在注册会话 IPC 之前，避免首次拉取设置时回退到默认值。
    await modelSettings.init();
    await ttsSettings.init();
    registerWindowIpc();
    registerSurfaceIpc();
    registerPetIpc();
    registerBrowserIpc();
    registerBrowserShortcut();
    registerCaptureIpc();
    if (__ANSWRA_FEATURE_INTERVIEW__) {
      const { registerInterviewIpc } = await import("./interview/interviewIpc");
      const { createInterviewOnboardingStore } = await import(
        "./interview/interviewOnboardingStore"
      );
      const { registerInterviewOnboardingIpc } = await import("./interview/interviewOnboardingIpc");
      const { pickInterviewResume } = await import("./interview/pickResumeFile");
      const interview = registerInterviewIpc(agentService);
      const onboardingStore = createInterviewOnboardingStore({ dataRoot: interviewDataRoot });
      // 旧版本在无资料完成/跳过时不会创建画像；启动时补齐，避免首轮读取报文件不存在。
      void onboardingStore.ensureProfile().catch((error: unknown) => {
        console.warn("[interview-onboarding] 画像文件补齐失败", error);
      });
      readInterviewProfileSeed = () => onboardingStore.readSeed();
      isInterviewProfileReady = async () => {
        const state = await onboardingStore.read();
        return state.status === "completed" || state.status === "skipped";
      };
      const onboarding = registerInterviewOnboardingIpc({
        store: onboardingStore,
        pickResumeFile: () => pickInterviewResume(getWindow() ?? null),
      });
      stopInterview = () => interview.stopActive();
      disposeInterview = () => interview.dispose();
      bindInterviewWindow = (window) => interview.bindWindow(window);
      // Agent 判定的阶段请求：资料整理说得清“直接开始演练”时，走 renderer 的显式开始路径。
      const unsubscribeStage = agentService.onInterviewStage((event) => {
        if (event.stage === "rehearsal") {
          interview.requestStage({ stage: "rehearsal", summary: event.summary });
          return;
        }
        // 演练/辅助 Bot 提交交接后：停采集 → 交给资料整理者 → 清空演练阶段 → 推送。
        void (async () => {
          try {
            await interview.stopActive();
          } catch (error) {
            console.warn("[interview-stage] 停止采集失败", error);
          }
          try {
            await agentService.handoffInterviewIntake(event.summary);
            onboarding.notify(await onboardingStore.endRehearsal());
          } catch (error) {
            console.error("[interview-stage] 交接失败", error);
          }
        })();
      });
      disposeInterviewOnboarding = () => {
        unsubscribeStage();
        onboarding.dispose();
      };
    }
    registerAmbientIpc((enabled) => ambientController?.setEnabled(enabled));
    registerConversationIpc(agentService, {
      canSend: () => modelRouter.canSend(),
    });
    registerModelIpc(modelRouter);
    registerConversationSessionIpc(agentService);
    registerConnectionIpc(agentService);
    registerAuthIpc(authService);
    registerRemoteHostIpc(remoteHostService);
    disposeTtsIpc = registerTtsIpc(ttsSettings, ttsService).dispose;
    disposeAsrIpc = registerAsrIpc(asrSettings).dispose;
    const startAgent = () => {
      void agentService
        .start()
        .catch((error) => console.error("[agent-service] failed to start", error));
    };
    if (__ANSWRA_FEATURE_WORKSPACE__) {
      const { createWorkspaceComposition } = await import("./workspace/composition");
      const workspace = createWorkspaceComposition(configDir);
      getWorkspaceRoot = workspace.getRoot;
      disposeWorkspace = workspace.dispose;
      void workspace
        .restoreRoot()
        .catch((error) => console.warn("[workspace] 根目录恢复失败", error))
        .finally(startAgent);
    } else {
      startAgent();
    }
    updateController = createUpdateController({
      isPackaged: app.isPackaged,
      currentVersion: app.getVersion(),
      configDir,
      quit: () => app.quit(),
      ...(process.platform === "darwin"
        ? {
            macSwapInstaller: createMacSwapInstaller({
              execPath: process.execPath,
              swapDir: join(configDir, "mac-update"),
              scriptPath: join(configDir, "mac-update", "swap.sh"),
            }),
          }
        : {}),
    });
    disposeUpdateIpc = registerUpdateIpc(updateController);
    // 第二次启动可能在启动等待期间已经重建主窗口，不能重复创建。
    if (!getWindow()) createManagedMainWindow();
    // 托盘只在桌宠首次启用后出现，之后保留恢复入口；关闭桌宠不销毁托盘。
    disposePetSettings = onPetSettingsChanged(() => ensurePetTray());
    ensurePetTray();
    void authService
      .restore()
      .catch((error) => console.warn("[auth] 登录态恢复失败", error))
      .finally(() => flushAuthUrls());
  });

  app.on("before-quit", (event) => {
    unregisterBrowserShortcut();
    if (quitComplete) return;
    event.preventDefault();
    if (quitShutdown) return;
    quitting = true;
    quitShutdown = shutdownForQuit();
  });

  app.on("activate", () => activateOrCreateMainWindow());

  app.on("window-all-closed", () => app.quit());
}

/** 桌宠启用后才创建托盘；已存在的托盘在关闭桌宠后保留「显示桌宠」入口。 */
function ensurePetTray(): void {
  if (petTray || !getPetSettings().enabled) return;
  petTray = createPetTray({
    isEnabled: () => getPetSettings().enabled,
    setEnabled: (enabled) => setPetEnabled(enabled),
    subscribe: (listener) => onPetSettingsChanged(() => listener()),
    openConversation: () => openFromTray({ type: "focus" }),
    openSettings: () => openFromTray({ type: "settings" }),
    openMainWindow: () => activateOrCreateMainWindow(),
    quit: () => app.quit(),
  });
}

/** 主窗口仍存在时直接复用；窗口刚重建时只激活，等 renderer 就绪后由用户再点一次。 */
function openFromTray(action: PetAction): void {
  if (!getWindow()) {
    activateOrCreateMainWindow();
    return;
  }
  forwardPetAction(action);
  activateOrCreateMainWindow();
}

async function shutdownForQuit(): Promise<void> {
  disposePetSettings?.();
  petTray?.dispose();
  petTray = undefined;
  disposeUpdateIpc?.();
  disposeTtsIpc?.();
  disposeAsrIpc?.();
  ttsService.dispose();
  updateController?.dispose();
  await remoteHostService.dispose();
  authService.dispose();
  try {
    await stopInterview();
  } catch (error) {
    console.warn("[app] 面试会话收口失败", error);
  }
  disposeInterview();
  disposeInterviewOnboarding();
  try {
    await agentService.stop();
  } catch (error) {
    console.warn("[app] Agent worker 收口失败", error);
  }
  computerService?.dispose();
  computerOverlay.dispose();
  disposeWorkspace?.();
  quitComplete = true;
  app.quit();
}

function createManagedMainWindow(): void {
  const window = createMainWindow();
  bindInterviewWindow(window);
  const controller = createAmbientThemeController(window, {});
  ambientController = controller;
  window.once("closed", () => {
    controller.dispose();
    if (ambientController === controller) ambientController = undefined;
    // Windows/Linux 没有托盘：主窗口关闭即退出。隐藏的复用窗口（截图 overlay、surface）
    // 仍然存在，不能依赖 window-all-closed 触发退出。
    if (process.platform !== "darwin" && !quitting) app.quit();
  });
}

/** 单实例复用与 macOS dock 激活的唯一入口：主窗口被关闭后不能再静默 focus 一个不存在的窗口。 */
function activateOrCreateMainWindow(): void {
  if (!app.isReady() || quitting) return;
  activateMainWindow({
    getWindow,
    prepareWindowToShow,
    createWindow: createManagedMainWindow,
    log: (message, details) => console.warn(message, details),
  });
}
