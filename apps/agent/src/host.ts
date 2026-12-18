import type { ConversationSnapshot, InterviewChatRole, TtsSpeakIntent } from "@answra/shared";
import {
  ActiveInterviewAssistConversationId,
  ActiveInterviewIntakeConversationId,
  INTERVIEW_AUDIO_CREDIT_BATCH,
} from "@answra/shared";
import type { LiveFrame, TurnOutcome } from "@answra/shared/schema";
import { screenshotAnswerAgent } from "./answer/agent";
import { AnswerApplication } from "./answer/application";
import { composeGeneralChatProfile } from "./bots/general/profile";
import { createBrowserJsTool, createBrowserPortBridge } from "./browser";
import { createComputerPortBridge, createComputerTools } from "./computer";
import { ConversationApplication } from "./conversation/application";
import { createConversationBots } from "./conversation/bots";
import { AgentRuntime } from "./core/agent/runtime";
import { createBotCatalog } from "./core/bot/catalog";
import { createInstructionIndex } from "./core/instruction";
import type { SessionInboxStore } from "./core/session/inboxStore";
import { MemoryInboxStore } from "./core/session/memoryInboxStore";
import { SessionFrameBus } from "./core/session/sessionFrameBus";
import { createLazySkillCatalog } from "./core/skill/catalog";
import type { SkillRoots } from "./core/skill/contracts";
import { createBuiltinToolRegistry } from "./core/tool";
import type { ConversationSessionCatalog } from "./core/transcript/catalog";
import { createContextTranscript } from "./core/transcript/contextTranscript";
import type { SessionItemStore } from "./core/transcript/itemStore";
import { MemorySessionItemStore } from "./core/transcript/memoryItemStore";
import { MemoryConversationStore } from "./core/transcript/memoryStore";
import type { ConversationStore } from "./core/transcript/store";
import { createInterviewRehearsalAgent, INTERVIEW_REHEARSAL_AGENT_ID } from "./interview/agent";
import { InterviewApplication } from "./interview/application";
import { createInterviewCoachAgent, INTERVIEW_COACH_AGENT_ID } from "./interview/coach/agent";
import type { InterviewDomainEvent } from "./interview/contracts";
import { createInterviewIntakeAgent, INTERVIEW_INTAKE_AGENT_ID } from "./interview/intake/agent";
import { InterviewProfileReviewRequests } from "./interview/tools/profileReviewRequests";
import { createInterviewProfileReviewTool } from "./interview/tools/profileReviewTool";
import { InterviewRehearsalRequests } from "./interview/tools/rehearsalRequests";
import { createInterviewRehearsalRequestTool } from "./interview/tools/rehearsalRequestTool";
import { toInterviewWorkerEvent } from "./interview/workerProjection";
import { createSessionDeletion, resolveWorkerSessionReleaser } from "./sessionDeletion";
import type { SpeechActivityEvent, VoiceSurface, VoiceTarget } from "./voice/contracts";
import { decideEchoGate } from "./voice/echoGate";
import type { RecognizerSource } from "./voice/input/transcription/local/recognizerPort";
import type { TranscriptionProviderSource } from "./voice/input/transcription/providerSource";
import type { TenVadSource } from "./voice/input/vad/tenVadEngine";
import { voicePolicyFor } from "./voice/policy";
import { SpeechProjector } from "./voice/projector";
import { type VoiceEchoEvidence, VoiceSession } from "./voice/session";
import { InterviewVoiceTarget } from "./voice/targets/interview";
import type { AgentCommand, AgentFrame } from "./worker/protocol";

/**
 * agent 与宿主进程之间的传输。agent 只认这个接口：宿主是 Electron utility
 * process、独立 sidecar 还是测试里的假传输，对运行时都一样。
 */
export interface AgentTransport {
  /** 上行帧：响应、change 与平台能力请求。 */
  send(frame: AgentFrame): void;
  /** 下行命令；同一 transport 只应注册一次。 */
  onCommand(listener: (command: AgentCommand) => void): void;
  /** 宿主收尾（Electron adapter 在此退出进程）；agent 只负责调用。 */
  close?(): void;
}

export interface AgentHostOptions {
  transport: AgentTransport;
  store?: ConversationStore;
  catalog?: ConversationSessionCatalog;
  /** durable 会话条目；desktop 宿主注入 SQLite 实现，测试可用内存实现。 */
  sessionItems?: SessionItemStore;
  /** 未投递输入收件箱；desktop 宿主注入 SQLite 实现，测试可用内存实现。 */
  sessionInbox?: SessionInboxStore;
  /**
   * 面试 VAD 的资源来源（预编译 TEN VAD wasm 由 desktop 组合根读盘后注入）。
   * 未注入时 interview-start 会显式失败：不静默降级为无 VAD 会话。
   */
  vad: TenVadSource;
  /**
   * 本地转录引擎的装配来源（manifest 校验 + addon 构造由 desktop 组合根注入）。
   * 未注入时 interview-start 会显式失败：不静默降级为无转录会话。
   */
  recognizer: RecognizerSource;
  /** 会话级转录 provider 装配点；缺省从 recognizer 构造本地 source。 */
  transcriptionProviderSource?: TranscriptionProviderSource;
  /**
   * candidate turn settle 合并参数（测试注入 settleMs:0 以获得同步结算）。
   * 缺省用默认窗口：真实面试延迟特征待校准后再收敛默认值。
   */
  turnSettler?: import("./voice/input/turns/settler").CandidateTurnSettlerOptions;
  /** 宿主注入的 Grep WASI worker 脚本路径；缺省时在 Agent 进程内执行。 */
  grepWorkerPath?: string;
  /** 宿主注入的 BrowserUse Worker 脚本路径；缺省时浏览器工具不可用。 */
  browserWorkerPath?: string;
  /**
   * 宿主是否已注入桌面操控执行器；缺省 false，不注册 computer.* 工具也不授权。
   * 只有真实执行器就绪时才应置 true，避免把不可用能力暴露给模型。
   */
  computerEnabled?: boolean;
  /**
   * skill 来源根目录，由宿主解析后注入；缺省表示本会话没有可用 skill。
   * 不提供任何默认目录——不回退到猜测路径。
   */
  skillRoots?: SkillRoots;
}

export interface AgentHost {
  runtime: ConversationApplication;
  answer: AnswerApplication;
  /** Publishes a domain event for desktop-main projection into renderer DTOs. */
  emitInterviewEvent(event: InterviewDomainEvent): void;
  dispose(): void;
  /** 退出屏障：abort 活动 run、等待最终落账并关闭 store；可重复调用。 */
  shutdown(): Promise<void>;
}

/** 云端令牌刷新请求的等待上限。 */
const TOKEN_REQUEST_TIMEOUT_MS = 10_000;

/**
 * Agent 组合根：把 worker transport、领域处理和运行时装配在一起。
 * 这是唯一允许知道"命令怎么分发"的地方——领域模块只暴露方法。
 * 桌面 adapter 通过 transport 下发上下文和用户输入；Agent 工具不经 transport 调用 desktop。
 */
export function startAgentHost({
  transport,
  store = new MemoryConversationStore(),
  catalog,
  sessionItems = new MemorySessionItemStore(),
  sessionInbox = new MemoryInboxStore(),
  vad,
  recognizer,
  transcriptionProviderSource,
  turnSettler,
  grepWorkerPath,
  browserWorkerPath,
  computerEnabled = false,
  skillRoots,
}: AgentHostOptions): AgentHost {
  /** 云端令牌的等待表：run 启动与 401 刷新共用同一条反向请求。 */
  const tokenRequests = new Map<
    string,
    {
      resolve: (value: string) => void;
      reject: (error: Error) => void;
      cleanup: () => void;
    }
  >();
  let requestSeq = 0;

  function requestAccessToken(options: { forceRefresh: boolean }): Promise<string> {
    const id = `token-request:${++requestSeq}`;
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = tokenRequests.get(id);
        if (!pending) return;
        tokenRequests.delete(id);
        pending.cleanup();
        pending.reject(new Error("令牌刷新超时"));
      }, TOKEN_REQUEST_TIMEOUT_MS);
      tokenRequests.set(id, {
        resolve,
        reject,
        cleanup: () => clearTimeout(timer),
      });
      transport.send({
        version: 1,
        type: "token-request",
        id,
        forceRefresh: options.forceRefresh,
      });
    });
  }

  const agentRuntime = new AgentRuntime({ tokenProvider: requestAccessToken });
  const contextTranscript = createContextTranscript({ items: sessionItems });
  const skillsReady = skillRoots ? createLazySkillCatalog(skillRoots) : undefined;
  const skills = skillsReady?.catalog;
  // 一个 agent 进程只有一个帧广播口：领域只发布，宿主决定谁订阅。
  const sessionFrames = new SessionFrameBus();
  const instructions = createInstructionIndex({
    onWarning: (message) => console.warn("[conversation][instruction]", message),
  });
  const tools = createBuiltinToolRegistry({
    ...(grepWorkerPath || browserWorkerPath
      ? {
          workerPaths: {
            ...(grepWorkerPath ? { grep: grepWorkerPath } : {}),
            ...(browserWorkerPath ? { browser: browserWorkerPath } : {}),
          },
        }
      : {}),
    ...(skills ? { skills } : {}),
    // 桌面端在本 registry 之外注册 BrowserUse，搜索/抓取描述要能指向它。
    hasBrowserTool: true,
  });
  // 浏览器工具在 agent 进程执行语义；desktop 只经窄帧提供 CDP 平台原语。
  const browser = createBrowserPortBridge(transport);
  tools.register(createBrowserJsTool(browser.port));
  // 桌面操控同样是工具能力：只有宿主声明执行器就绪时才注册与授权。
  const computer = computerEnabled ? createComputerPortBridge(transport) : undefined;
  if (computer !== undefined) {
    const computerTools = createComputerTools(computer.port);
    tools.register(computerTools.observe);
    tools.register(computerTools.act);
    tools.register(computerTools.app);
    tools.register(computerTools.guide);
  }
  // 交接请求只在内存里过一手；工具提交，Turn 结束后宿主取走并切阶段。
  const profileReviewRequests = new InterviewProfileReviewRequests();
  const rehearsalRequests = new InterviewRehearsalRequests();
  /**
   * 面试会话的显式归属：VAD/ASR 结算按它选 Application。
   * 新会话 ID 不携带领域语义，角色只能由命令登记，不能靠前缀猜；历史过滤不走这里，
   * 而是读持久化的 `sessions.mode`。
   */
  const interviewRoles = new Map<string, InterviewChatRole | "intake">();
  tools.register(createInterviewProfileReviewTool(profileReviewRequests));
  tools.register(createInterviewRehearsalRequestTool(rehearsalRequests));
  const conversationBots = createConversationBots({
    agentRuntime,
    store,
    transcript: contextTranscript,
    tools,
    instructions,
    profile: composeGeneralChatProfile({
      browser: true,
      ...(computerEnabled ? { computer: true } : {}),
    }),
    ...(skills ? { skills } : {}),
  });
  const conversationCatalog = createBotCatalog(conversationBots);
  const answerAgent = agentRuntime.registerAgent(screenshotAnswerAgent);
  const interviewAgent = agentRuntime.registerAgent(
    createInterviewRehearsalAgent({
      store,
      transcript: contextTranscript,
      tools,
    }),
  );
  const interviewIntakeAgent = agentRuntime.registerAgent(
    createInterviewIntakeAgent({
      store,
      transcript: contextTranscript,
      tools,
    }),
  );
  const interviewCoachAgent = agentRuntime.registerAgent(
    createInterviewCoachAgent({
      store,
      transcript: contextTranscript,
      tools,
    }),
  );
  const runtime = new ConversationApplication({
    agentRuntime,
    store,
    catalog: conversationCatalog,
    sessionItems,
    sessionInbox,
    sessionFrames,
    contextTranscript,
    onSnapshot: async (snapshot) => emitConversationSnapshot(snapshot),
    onTeamError: (error) => {
      console.warn("[conversation][team] failed", {
        error: error instanceof Error ? error.message : "unknown",
      });
    },
  });
  const answer = new AnswerApplication({
    agentRuntime,
    store,
    executor: answerAgent,
    authorAgentId: screenshotAnswerAgent.id,
    sessionFrames,
  });

  const interview = new InterviewApplication({
    agentRuntime,
    store,
    executor: interviewAgent,
    authorAgentId: INTERVIEW_REHEARSAL_AGENT_ID,
    mode: "rehearsal",
    requestAccessToken: () => requestAccessToken({ forceRefresh: false }),
    sessionItems,
    sessionInbox,
    sessionFrames,
    contextTranscript,
    onSnapshot: async (snapshot) => emitConversationSnapshot(snapshot),
    onTurnCommitted: (turn) => emitInterviewEvent({ type: "turn-committed", turn }),
    // 朗读投影由 SpeechProjector 独占：这里只交付收口事实，不持有序号/静音状态。
    onAssistantReply: (conversationId, message) => {
      speechProjector.onAssistantReply(conversationId, message.id);
    },
    onTurnFinished: (conversationId, outcome) => {
      // 中止/失败不会走 onAssistantReply，仍要给已开的朗读流收口，否则桌面
      // 的 utterance 会挂在 auto map 里永不关闭；但只能丢弃缓冲，不能 flush
      // 尾巴——否则被打断那半句还会被合成出来读给用户。
      speechProjector.onTurnFinished(conversationId, outcome);
      finishProfileReview(conversationId, outcome);
    },
    onError: (stage, error) => {
      console.warn("[interview-reply] failed", {
        stage,
        error: error instanceof Error ? error.message : "unknown",
      });
    },
  });
  const interviewIntake = new InterviewApplication({
    agentRuntime,
    store,
    executor: interviewIntakeAgent,
    authorAgentId: INTERVIEW_INTAKE_AGENT_ID,
    mode: "intake",
    requestAccessToken: () => requestAccessToken({ forceRefresh: false }),
    sessionItems,
    sessionInbox,
    sessionFrames,
    onSnapshot: async (snapshot) => emitConversationSnapshot(snapshot),
    onTurnCommitted: () => undefined,
    // 资料整理是口语对话：正文增量由同一 SpeechProjector 朗读，收口也要走同一路径。
    onAssistantReply: (conversationId, message) => {
      speechProjector.onAssistantReply(conversationId, message.id);
    },
    onTurnFinished: (conversationId, outcome) => {
      speechProjector.onTurnFinished(conversationId, outcome);
      // 资料整理者可以在用户明确要求时把阶段交给演练官。
      finishRehearsalRequest(conversationId, outcome);
    },
    onError: (stage, error) => {
      console.warn("[interview-intake] failed", {
        stage,
        error: error instanceof Error ? error.message : "unknown",
      });
    },
  });

  const interviewCoach = new InterviewApplication({
    agentRuntime,
    store,
    executor: interviewCoachAgent,
    authorAgentId: INTERVIEW_COACH_AGENT_ID,
    mode: "assist",
    requestAccessToken: () => requestAccessToken({ forceRefresh: false }),
    sessionItems,
    sessionInbox,
    sessionFrames,
    onSnapshot: async (snapshot) => emitConversationSnapshot(snapshot),
    onTurnCommitted: () => undefined,
    onTurnFinished: (conversationId, outcome) => finishProfileReview(conversationId, outcome),
    onError: (stage, error) => {
      console.warn("[interview-coach] failed", {
        stage,
        error: error instanceof Error ? error.message : "unknown",
      });
    },
  });

  /**
   * 语音结算与开口打断共用同一套领域解析：会话 ID 不带领域语义，只能读显式登记的角色。
   * 未登记时只对三个固定 ID 兜底；其余会话不进语音能力层（不朗读、不打断）。
   */
  const rehearsalTarget = new InterviewVoiceTarget(interview, "rehearsal");
  const assistTarget = new InterviewVoiceTarget(interviewCoach, "assist");
  const intakeTarget = new InterviewVoiceTarget(interviewIntake, "intake");

  function resolveVoiceTarget(conversationId: string): VoiceTarget {
    const role = interviewRoles.get(conversationId);
    if (role === "intake" || (!role && conversationId === ActiveInterviewIntakeConversationId))
      return intakeTarget;
    if (role === "assist" || (!role && conversationId === ActiveInterviewAssistConversationId))
      return assistTarget;
    return rehearsalTarget;
  }

  function voiceSurfaceFor(conversationId: string): VoiceSurface | undefined {
    const role = interviewRoles.get(conversationId);
    if (role !== undefined)
      return role === "intake" ? "intake" : role === "assist" ? "assist" : "rehearsal";
    if (conversationId === ActiveInterviewIntakeConversationId) return "intake";
    if (conversationId === ActiveInterviewAssistConversationId) return "assist";
    return undefined;
  }

  const voiceSession = new VoiceSession({
    // 语音按显式登记的角色落到对应领域；未登记时只对三个固定 ID 兜底。
    resolveTarget: resolveVoiceTarget,
    vad,
    recognizer,
    providerSource: transcriptionProviderSource,
    turnSettler,
    onSpeechActivity: handleSpeechActivity,
    emit: (event) => emitInterviewEvent(event),
  });
  let audioCreditSessionId: string | undefined;
  let uncreditedAudioFrames = 0;

  /** 朗读投影独占序号与静音状态；能否朗读由表面策略决定，不再按领域 hardcode。 */
  const speechProjector = new SpeechProjector({
    resolveSurface: voiceSurfaceFor,
    noteBargeEpoch: (conversationId) => voiceSession.noteBarge(conversationId),
    emit: emitTtsSpeak,
    emitStop: (conversationId) => {
      if (disposed) return;
      transport.send({ version: 1, type: "tts-stop", conversationId });
    },
  });

  function emitInterviewEvent(event: InterviewDomainEvent): void {
    if (disposed) return;
    // 转录错误目前没有 renderer 消费者：至少在 dev 终端留下会话、错误码与可重试性，
    // 否则云端 ASR 失败时表现为「说话没有任何反应」。Key 与响应正文不进日志。
    if (event.type === "transcript-event" && event.event.kind === "error") {
      console.warn("[interview-transcription] segment failed", {
        sessionId: event.event.sessionId,
        code: event.event.code,
        retryable: event.event.retryable,
      });
    }
    transport.send({ version: 1, type: "voice-event", event: toInterviewWorkerEvent(event) });
  }

  function emitTtsSpeak(intent: TtsSpeakIntent): void {
    if (disposed) return;
    transport.send({ version: 1, type: "tts-speak", ...intent });
  }

  /**
   * 开口打断：先停朗读，再取消模型 Turn，采集/VAD/ASR 完全不动。
   *
   * 顺序不能反：`interruptReply` 只发取消、不等待 Turn 收口，先取消会让声音
   * 多活到 `turn-end`。策略是唯一判据，辅助仍走 settled，不会被 onset 打断。
   */
  function handleSpeechActivity(
    event: SpeechActivityEvent,
    conversationId: string | undefined,
    echo: VoiceEchoEvidence | undefined,
  ): void {
    if (disposed || conversationId === undefined) return;
    if (event.type !== "speech-started" || event.source !== "candidate") return;
    const surface = voiceSurfaceFor(conversationId);
    if (surface === undefined) return;
    const policy = voicePolicyFor(surface);
    if (policy.bargeIn !== "onset") return;
    // 先判回声：自回声整句丢弃，既不能打断，也不能进入 ASR/turn。
    if (policy.echoGate && decideEchoGate(echo) === "suppress") {
      voiceSession.suppressUtterance(event.sessionId, event.utteranceId);
      return;
    }
    if (policy.speakReplies) speechProjector.abort(conversationId);
    if (policy.cancelReply) resolveVoiceTarget(conversationId).cancelReply(conversationId);
  }

  /** 正文增量走 live 通道；丢帧只少读几个字，不能改走 durable 等收口。 */
  function handleLiveFrameForTts(frame: LiveFrame): void {
    if (disposed) return;
    speechProjector.onLiveFrame(frame);
  }

  /**
   * Turn 正常收口后才兑现交接：失败或中止的回合不切阶段，也丢弃残留请求。
   * 工具只提交请求，阶段事实仍由桌面宿主在收到事件后改写。
   */
  function finishProfileReview(conversationId: string, outcome: TurnOutcome): void {
    if (outcome !== "completed") {
      profileReviewRequests.clear(conversationId);
      return;
    }
    const request = profileReviewRequests.take(conversationId);
    if (!request || disposed) return;
    transport.send({
      version: 1,
      type: "interview-stage",
      stage: "profile-review",
      conversationId,
      reason: request.reason,
      summary: request.summary,
    });
  }

  /**
   * 资料整理者请求开始演练：同样等 Turn 正常收口才兑现。
   * 会话创建、阶段写入与开场都由宿主/renderer 的显式开始路径完成，这里只发请求。
   */
  function finishRehearsalRequest(conversationId: string, outcome: TurnOutcome): void {
    if (outcome !== "completed") {
      rehearsalRequests.clear(conversationId);
      return;
    }
    const request = rehearsalRequests.take(conversationId);
    if (!request || disposed) return;
    transport.send({
      version: 1,
      type: "interview-stage",
      stage: "rehearsal",
      conversationId,
      summary: request.focus,
    });
  }

  function emitConversationSnapshot(snapshot: ConversationSnapshot): void {
    if (disposed) return;
    transport.send({ version: 1, type: "conversation-snapshot", snapshot });
  }

  // 删除是跨「持久化 + 领域运行时」的生命周期用例：命令只做参数校验，
  // 顺序与路由由这一个组合入口持有，避免各入口各自拼 catalog.delete。
  const deleteSession =
    catalog === undefined
      ? undefined
      : createSessionDeletion({
          catalog,
          resolve: resolveWorkerSessionReleaser({
            conversation: runtime,
            interview,
            interviewAssist: interviewCoach,
            interviewIntake,
          }),
          onReleased: (conversationId) => {
            // 这些是宿主自有、不在 Application 内的会话级残留。
            interviewRoles.delete(conversationId);
            speechProjector.clear(conversationId);
            profileReviewRequests.clear(conversationId);
            rehearsalRequests.clear(conversationId);
          },
        });

  let disposed = false;
  let shutdownPromise: Promise<void> | undefined;

  // 一个 agent 进程只有一个帧广播口：宿主只做转发，不重排、不合并。
  sessionFrames.subscribe({
    onFrame: (frame) => {
      if (disposed) return;
      transport.send({ version: 1, type: "session-frame", frame });
    },
    onLiveFrame: (frame) => {
      if (disposed) return;
      transport.send({ version: 1, type: "live-frame", frame });
    },
  });
  // TTS 单独订阅 live 增量：只读演练正文，不参与帧转发与渲染层的序号语义。
  sessionFrames.subscribe({ onLiveFrame: (frame) => handleLiveFrameForTts(frame) });

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    // 运行时马上关闭：挂起内容不做异步结算，显式丢弃而非冒险 race。
    voiceSession.dispose();
    void interview.stop();
    void interviewIntake.stop();
    void interviewCoach.stop();
    interview.dispose();
    interviewIntake.dispose();
    interviewCoach.dispose();
    rejectTokenRequests();
    computer?.close();
    skillsReady?.dispose();
    void tools.dispose().catch((error: unknown) => {
      console.warn("[agent] tool cleanup failed", error);
    });
    runtime.dispose();
  }

  function shutdown(): Promise<void> {
    shutdownPromise ??= (async () => {
      voiceSession.dispose();
      await interview
        .shutdown()
        .catch((error: unknown) => console.warn("[interview-reply] stop failed", error));
      await interviewIntake
        .shutdown()
        .catch((error: unknown) => console.warn("[interview-intake] stop failed", error));
      await interviewCoach
        .shutdown()
        .catch((error: unknown) => console.warn("[interview-coach] stop failed", error));
      await runtime.shutdown();
      await agentRuntime.shutdown();
      disposed = true;
      rejectTokenRequests();
      browser.close();
      computer?.close();
      runtime.dispose();
      skillsReady?.dispose();
      await tools.dispose().catch((error: unknown) => {
        console.warn("[agent] tool cleanup failed", error);
      });
      await store.close();
    })();
    return shutdownPromise;
  }

  function rejectTokenRequests(): void {
    for (const pending of tokenRequests.values()) {
      pending.cleanup();
      pending.reject(new Error("本地 AI 服务已关闭"));
    }
    tokenRequests.clear();
  }

  transport.onCommand((command) => {
    void handle(command);
  });

  async function handle(command: AgentCommand): Promise<void> {
    if (command.type === "shutdown") {
      try {
        await shutdown();
      } catch (error) {
        console.error("[agent] shutdown failed", error);
      } finally {
        transport.close?.();
      }
      return;
    }
    // 宿主对令牌刷新的回答：不经过 run()，也不回响应帧。
    if (command.type === "token") {
      const pending = tokenRequests.get(command.id);
      if (!pending) return;
      tokenRequests.delete(command.id);
      pending.cleanup();
      // 本地端点可以合法地返回空 token（不需要 Authorization）；只有显式 error
      // 才是失败，不能把空字符串当成“没有回答”。
      if (command.error !== undefined) pending.reject(new Error(command.error));
      else pending.resolve(command.accessToken ?? "");
      return;
    }
    // 宿主对浏览器平台原语的回答：只完成端口等待，不经过 run()，也不回响应帧。
    if (command.type === "browser-execute-result") {
      browser.resolve(command);
      return;
    }
    if (command.type === "computer-execute-result") {
      computer?.resolve(command);
      return;
    }
    if (command.type === "interview-audio-frame" || command.type === "voice-audio-frame") {
      const result = voiceSession.acceptFrame(command.frame);
      if (!result.accepted) {
        console.warn("[voice-audio] frame rejected", result.code);
      } else if (command.frame.sessionId === audioCreditSessionId) {
        uncreditedAudioFrames += 1;
        if (uncreditedAudioFrames >= INTERVIEW_AUDIO_CREDIT_BATCH) {
          transport.send({
            version: 1,
            type: "voice-audio-credit",
            sessionId: audioCreditSessionId,
            count: uncreditedAudioFrames,
          });
          uncreditedAudioFrames = 0;
        }
      }
      return;
    }
    if (command.type === "interview-input-signal" || command.type === "voice-input-signal") {
      voiceSession.acceptInputSignal(command.signal);
      return;
    }
    try {
      transport.send({
        version: 1,
        type: "response",
        id: command.id,
        ok: true,
        value: await run(command),
      });
    } catch (error) {
      transport.send({
        version: 1,
        type: "response",
        id: command.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async function run(command: AgentCommand): Promise<unknown> {
    switch (command.type) {
      case "interview-start":
      case "voice-start": {
        // 语音会话不一定先经过 open；角色随启动命令一起登记，结算才能落对领域 target。
        if (command.role) interviewRoles.set(command.conversationId, command.role);
        await voiceSession.start(command.sessionId, command.conversationId, command.transcription);
        audioCreditSessionId = command.sessionId;
        uncreditedAudioFrames = 0;
        return undefined;
      }
      case "interview-capture-ready":
      case "voice-capture-ready":
        if (!voiceSession.captureReady(command.sessionId)) throw new Error("语音会话已失效");
        return undefined;
      case "interview-capture-failed":
      case "voice-capture-failed":
        voiceSession.captureFailed(command.sessionId);
        clearAudioCredits(command.sessionId);
        return undefined;
      case "interview-stop":
      case "voice-stop":
        // 停止即结算：用户刚说完就按停，不再等 settle 窗口，内容不丢。
        voiceSession.stop(command.sessionId);
        clearAudioCredits(command.sessionId);
        return undefined;
      case "configure":
        runtime.configure(command.config);
        return undefined;
      case "workspace-context":
        runtime.setWorkspaceRoot(command.root);
        interview.setWorkspaceRoot(command.root);
        interviewIntake.setWorkspaceRoot(command.root);
        interviewCoach.setWorkspaceRoot(command.root);
        // 工作区来源的 skill 随工作区变化重扫；结果迟到会被 catalog 自身丢弃。
        void skillsReady?.setWorkspaceRoot(command.root);
        return undefined;
      case "interview-context":
        interview.setInterviewDataRoot(command.root);
        interview.setProfileSeed(command.seed);
        interview.setProfileReady(command.profileReady);
        interviewIntake.setInterviewDataRoot(command.root);
        interviewIntake.setProfileSeed(command.seed);
        // 制作分身本身就是引导阶段，不受 profileReady 影响，仍会主动开场。
        interviewCoach.setInterviewDataRoot(command.root);
        interviewCoach.setProfileSeed(command.seed);
        return undefined;
      case "interview-message":
        interviewRoles.set(command.conversationId, "rehearsal");
        return interview.sendText(command.conversationId, command.text);
      case "interview-snapshot":
        interviewRoles.set(command.conversationId, "rehearsal");
        return interview.getSnapshot(command.conversationId);
      case "interview-rehearsal-open":
        interviewRoles.set(command.conversationId, "rehearsal");
        return interview.open(command.conversationId);
      case "interview-rehearsal-begin":
        // 用户显式「开始面试演练」：只有这里和麦克风启动会触发演练开场。
        interviewRoles.set(command.conversationId, "rehearsal");
        // 从资料整理交接过来的重点只进开场请求，不写 transcript。
        if (command.handoff !== undefined)
          interview.setHandoffTask(command.conversationId, command.handoff);
        return interview.beginSession(command.conversationId);
      case "interview-assist-open":
        interviewRoles.set(command.conversationId, "assist");
        return interviewCoach.open(command.conversationId);
      case "interview-assist-message":
        interviewRoles.set(command.conversationId, "assist");
        return interviewCoach.sendText(command.conversationId, command.text);
      case "interview-assist-snapshot":
        interviewRoles.set(command.conversationId, "assist");
        return interviewCoach.getSnapshot(command.conversationId);
      case "interview-new-conversation": {
        // 角色来自命令本身；不使用会话 ID 前缀或默认回落猜领域。
        interviewRoles.set(command.conversationId, command.role);
        const app = command.role === "assist" ? interviewCoach : interview;
        // 新建只建立空会话：演练等麦克风/「开始」显式开场，辅助等用户输入。
        return { snapshot: await app.createConversation(command.conversationId) };
      }
      case "interview-clear-conversation": {
        interviewRoles.set(command.conversationId, command.role);
        const app = command.role === "assist" ? interviewCoach : interview;
        const snapshot = await app.clearConversation(command.conversationId);
        emitConversationSnapshot(snapshot);
        return snapshot;
      }
      case "interview-session-list": {
        if (!catalog) throw new Error("面试会话历史不可用");
        // 模式是持久化事实：按 scope + mode 分区，不读运行时作者 Agent。
        return catalog.list({
          scope: "interview",
          mode: command.role,
          ...(command.cursor === undefined ? {} : { cursor: command.cursor }),
          ...(command.limit === undefined ? {} : { limit: command.limit }),
        });
      }
      case "interview-session-delete": {
        if (!deleteSession) throw new Error("面试会话历史不可用");
        return deleteSession.deleteConversation(command.conversationId, {
          scope: "interview",
          mode: command.role,
        });
      }
      case "interview-intake-open":
        interviewRoles.set(command.conversationId, "intake");
        // 资料整理重新进入时要消费待办交接；其它 open 保持严格只读。
        return interviewIntake.beginSession(command.conversationId);
      case "interview-intake-message":
        interviewRoles.set(command.conversationId, "intake");
        return interviewIntake.sendMessage(command.conversationId, {
          text: command.text,
          images: command.images,
        });
      case "interview-intake-snapshot":
        interviewRoles.set(command.conversationId, "intake");
        return interviewIntake.getSnapshot(command.conversationId);
      case "interview-intake-handoff":
        interviewIntake.setHandoffTask(command.conversationId, command.summary);
        return undefined;
      case "chat-send":
        return runtime.enqueue(
          command.botId,
          command.conversationId,
          command.request,
          command.accessToken,
        );
      case "team-send":
        return runtime.enqueueTeamMessage(
          command.teamId,
          command.conversationId,
          command.request,
          command.accessToken,
        );
      case "answer-send":
        return answer.run(command.conversationId, command.request, command.accessToken);
      case "snapshot":
        return runtime.getSnapshot(command.conversationId);
      case "bot-list":
        return runtime.listBots();
      case "session-list":
        if (!catalog) throw new Error("会话历史不可用");
        return catalog.list(command.query);
      case "session-delete":
        if (!deleteSession) throw new Error("会话历史不可用");
        return deleteSession.deleteConversation(command.conversationId);
      // 条目帧按会话领域读取：Answer 的条目只存在内存里，与会话共用读取契约。
      case "read-frames": {
        const scope = await store.scopeOf(command.conversationId);
        if (scope === "answer")
          return answer.readFramesAfter(command.conversationId, command.afterSeq);
        return runtime.readFramesAfter(command.conversationId, command.afterSeq);
      }
      case "create-conversation":
        return runtime.createConversation(command.conversationId, command.selection);
      case "create-answer-conversation":
        return answer.createConversation(command.conversationId);
      case "clear-conversation": {
        const scope = await store.scopeOf(command.conversationId);
        const snapshot =
          scope === "answer"
            ? await answer.clearConversation(command.conversationId)
            : await runtime.clearConversation(command.conversationId);
        emitConversationSnapshot(snapshot);
        return snapshot;
      }
      case "compact-conversation":
        return runtime.compactConversation(command.conversationId, command.accessToken, {
          ...(command.instructions === undefined ? {} : { instructions: command.instructions }),
        });
      case "append-user-message":
        return runtime.appendUserMessage(command.conversationId, command.text);
      case "cancel-turn": {
        // 会话所属领域唯一：scope 不明的取消直接忽略，避免为别人的会话创建 Scheduler。
        const scope = await store.scopeOf(command.conversationId);
        if (scope === "interview") {
          if (command.role === "assist") {
            interviewCoach.cancel(command.conversationId, command.turnId);
          } else if (command.role === "rehearsal") {
            interview.cancel(command.conversationId, command.turnId);
          } else {
            const snapshot = await store.load(command.conversationId);
            if (snapshot.activeAgentId === INTERVIEW_INTAKE_AGENT_ID) {
              interviewIntake.cancel(command.conversationId, command.turnId);
            } else {
              interview.cancel(command.conversationId, command.turnId);
            }
          }
        } else if (scope === "conversation") {
          runtime.cancel(command.conversationId, command.turnId);
        } else if (scope === "answer") {
          answer.cancel(command.conversationId, command.turnId);
        }
        return undefined;
      }
      case "wait-queue":
        return runtime.waitForQueue(command.conversationId, command.queueId);
      case "wait-queue-start":
        return runtime.waitForQueueStart(command.conversationId, command.queueId);
      case "queue-position":
        return runtime.getQueuePosition(command.conversationId, command.queueId);
      case "ping":
        return undefined;
      // shutdown/token 在上面就被拦下：不发响应帧。
      case "shutdown":
      case "token":
      case "interview-audio-frame":
      case "voice-audio-frame":
        return undefined;
    }
  }

  function clearAudioCredits(sessionId: string): void {
    if (audioCreditSessionId !== sessionId) return;
    audioCreditSessionId = undefined;
    uncreditedAudioFrames = 0;
  }

  return {
    runtime,
    answer,
    emitInterviewEvent,
    dispose,
    shutdown,
  };
}
