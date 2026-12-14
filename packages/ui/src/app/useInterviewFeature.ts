/**
 * 面试域在窗口根的唯一组合入口：引导阶段、活动会话、子模式与语音宿主。
 *
 * 语音宿主必须活在面板之上——面板只是它的一个投影面，关闭面板不能让采集、
 * 参考总线或朗读跟着消失。阶段事实也在这里判定：同一份 `wizard.json` 决定入口
 * 落在引导、制作分身还是演练，面板不再各自推导。
 */
import {
  ActiveInterviewIntakeConversationId,
  type DesktopBridge,
  type InterviewChatOpenResult,
} from "@answra/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import type { InterviewTextChatMode } from "../interview/chat/useInterviewTextChat";
import {
  type InterviewOnboardingHandle,
  useInterviewOnboarding,
} from "../interview/onboarding/useInterviewOnboarding";
import { type InterviewVoiceHandle, useInterviewVoice } from "../interview/voice/useInterviewVoice";
import { publishActivity } from "../session/activityFacts";
import { ACTOR_IDS, declareActor, withdrawActor } from "../session/actorCatalog";
import { type InterviewSessionsHandle, useInterviewSessions } from "./useInterviewSessions";

/** 面试入口当前落在哪个阶段；引导未完成时不展示会话面板。 */
export type InterviewFeatureStage = "onboarding" | "intake" | "rehearsal";

export interface InterviewFeatureHandle {
  stage: InterviewFeatureStage;
  mode: InterviewTextChatMode;
  setMode: (mode: InterviewTextChatMode) => void;
  /** 当前子模式的活动会话 ID；切模式或切会话都会换绑定，进而结束上一段语音。 */
  conversationId: string;
  sessions: InterviewSessionsHandle;
  onboarding: InterviewOnboardingHandle;
  /** 正在从制作分身切到演练：期间保持资料页，等空会话建好再挂载对话区。 */
  startingRehearsal: boolean;
  /** 对话区按钮正在提交开场 Turn；只给按钮反馈与防重复，不代表采集状态。 */
  beginningRehearsal: boolean;
  /**
   * 进入演练：停 intake 采集、写阶段事实、新建空会话；不请求模型、不开麦。
   * `handoff` 是资料整理交接过来的重点，暂存到用户点开始时才进入开场请求。
   * 返回 `beginFailure` 而不是抛出，让调用方仍能进入演练页点按钮重试。
   */
  startRehearsal: (handoff?: string) => Promise<{ beginFailure?: unknown }>;
  /** 对话区「开始面试演练」：对当前会话提交开场 Turn，麦克风由面板在同一手势内启动。 */
  beginRehearsal: () => Promise<InterviewChatOpenResult>;
  voice: InterviewVoiceHandle;
}

/**
 * @param enabled 当前构建是否提供面试功能。关闭时传入 `undefined` 宿主，
 *   所有子 hook 退化为惰性状态，不订阅音频、不发起 IPC。
 * @param active 当前应用是否处于面试模式；未进入时不读取引导状态，
 *   避免为一次文件读取在启动期就拉起面试域。
 */
export function useInterviewFeature(
  platform: DesktopBridge | undefined,
  enabled: boolean,
  active: boolean,
): InterviewFeatureHandle {
  const host = enabled ? platform : undefined;
  const sessions = useInterviewSessions(host);
  const onboarding = useInterviewOnboarding(active ? host : undefined);
  const [mode, setMode] = useState<InterviewTextChatMode>("rehearsal");
  const [startingRehearsal, setStartingRehearsal] = useState(false);
  const [beginningRehearsal, setBeginningRehearsal] = useState(false);
  const conversationId = sessions.activeId(mode);

  // 交接重点绑定到新建的会话：用户换会话或换模式后不能被旧场次的说明污染。
  const handoffRef = useRef<{ conversationId: string; handoff: string } | undefined>(undefined);

  // 阶段只由引导状态派生；切换演练期间保持资料页，直到空会话建好。
  const stage: InterviewFeatureStage = startingRehearsal
    ? "intake"
    : onboarding.state?.status === "pending"
      ? "onboarding"
      : onboarding.state?.rehearsalStartedAt
        ? "rehearsal"
        : onboarding.state
          ? "intake"
          : "onboarding";

  // 制作分身与演练共用同一段语音宿主：会话 ID 决定朗读范围，角色决定 Agent 落点。
  const voice = useInterviewVoice(
    host,
    stage === "rehearsal" ? conversationId : ActiveInterviewIntakeConversationId,
    stage === "rehearsal" ? mode : undefined,
  );
  // 面试域发布自己的语音事实：麦克风只在面试模式里代表「在听」，其他模式不冒领。
  const listening = active && (voice.active || voice.starting);
  // 演练与资料整理是两个工位：阶段切换时下线旧工位、上线新工位。
  const actorId = stage === "rehearsal" ? ACTOR_IDS.interview : ACTOR_IDS.intake;
  const actorConversationId =
    stage === "rehearsal" ? conversationId : ActiveInterviewIntakeConversationId;
  useEffect(() => {
    publishActivity(actorId, {
      pending: false,
      thinking: false,
      working: false,
      replying: false,
      waiting: false,
      listening,
    });
  }, [actorId, listening]);
  useEffect(() => () => publishActivity(actorId, undefined), [actorId]);
  useEffect(() => {
    if (!active) return;
    declareActor({ actorId, mode: "interview", conversationId: actorConversationId });
    return () => withdrawActor(actorId);
  }, [active, actorId, actorConversationId]);

  const stopVoice = voice.stop;
  const startOnboardingRehearsal = onboarding.startRehearsal;
  const startNewRehearsal = sessions.startNewRehearsal;
  const beginSession = sessions.beginRehearsal;

  const startRehearsal = useCallback(
    async (handoff?: string): Promise<{ beginFailure?: unknown }> => {
      setStartingRehearsal(true);
      try {
        // 切阶段前先停采集，避免残留帧继续落进资料会话。
        await stopVoice();
        await startOnboardingRehearsal();
        try {
          // 每次进入都是新会话；开场与开麦都留给对话区的显式按钮。
          const conversationId = await startNewRehearsal();
          const summary = handoff?.trim();
          handoffRef.current = summary ? { conversationId, handoff: summary } : undefined;
          return {};
        } catch (beginFailure) {
          return { beginFailure };
        }
      } finally {
        setStartingRehearsal(false);
      }
    },
    [startNewRehearsal, startOnboardingRehearsal, stopVoice],
  );

  const beginRehearsal = useCallback(async (): Promise<InterviewChatOpenResult> => {
    const bound = handoffRef.current;
    const handoff = bound?.conversationId === conversationId ? bound.handoff : undefined;
    setBeginningRehearsal(true);
    try {
      const result = await beginSession(conversationId, handoff);
      // 失败时保留交接说明，点按钮重试仍带着它；成功才消费掉。
      if (bound?.conversationId === conversationId) handoffRef.current = undefined;
      return result;
    } finally {
      setBeginningRehearsal(false);
    }
  }, [beginSession, conversationId]);

  // Agent 判定的「直接开始演练」请求与按钮共用同一路径；活动阶段/初始化中一律忽略。
  const activeRef = useRef(active);
  activeRef.current = active;
  const stageRef = useRef(stage);
  stageRef.current = stage;
  const startingRehearsalRef = useRef(startingRehearsal);
  startingRehearsalRef.current = startingRehearsal;
  const startRehearsalRef = useRef(startRehearsal);
  startRehearsalRef.current = startRehearsal;

  useEffect(() => {
    if (!host?.onInterviewStageRequest) return;
    return host.onInterviewStageRequest((request) => {
      if (!activeRef.current || request.stage !== "rehearsal") return;
      if (stageRef.current === "rehearsal" || startingRehearsalRef.current) return;
      void startRehearsalRef.current(request.summary).catch(() => undefined);
    });
  }, [host]);

  return {
    stage,
    mode,
    setMode,
    conversationId,
    sessions,
    onboarding,
    startingRehearsal,
    beginningRehearsal,
    startRehearsal,
    beginRehearsal,
    voice,
  };
}
