/**
 * 面试会话级的语音宿主：把中立语音宿主绑定到当前「子模式 + 会话」，并负责绑定生命周期。
 *
 * 只有三种情况会结束一段语音会话：显式停止、切换子模式/会话、离开面试模式。
 * 关闭面板或切到设置不影响采集——面板只是同一份事实的一个投影面。
 */
import type { DesktopBridge, InterviewChatRole } from "@answra/shared";
import { INTERVIEW_AUDIO_CREDIT_WINDOW } from "@answra/shared";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useVoiceConversation } from "../../voice/useVoiceConversation";
import { createInterviewVoicePort } from "./interviewVoicePort";

export interface InterviewVoiceHandle {
  /** 采集与电平的唯一事实来源；bar 与面板都读这一份。 */
  active: boolean;
  starting: boolean;
  level: number;
  levels: readonly number[];
  error?: string;
  modelFailure: boolean;
  needsSignIn: boolean;
  needsModelSetup: boolean;
  /** 开麦/停麦；开麦前不打断，调用方按场景自行决定是否先停朗读。 */
  toggle: () => void;
  /** 显式开麦：给用户确认后的开始按钮用，必须在点击手势内同步发起。 */
  start: () => Promise<void>;
  /** 只打断当前朗读，不停采集。 */
  stopSpeech: () => void;
  /** 停止整段语音会话：先停朗读，再停采集。 */
  stop: () => Promise<void>;
  ttsFailure?: string;
  dismissTtsFailure: () => void;
}

interface VoiceBinding {
  conversationId: string;
  role: InterviewChatRole | undefined;
}

export function useInterviewVoice(
  platform: DesktopBridge | undefined,
  conversationId: string,
  role?: InterviewChatRole,
): InterviewVoiceHandle {
  const port = useMemo(
    () => createInterviewVoicePort(platform, conversationId, role),
    [platform, conversationId, role],
  );
  const stopTts = useMemo(() => {
    const stop = platform?.stopTts;
    return stop === undefined ? undefined : (id: string) => stop({ conversationId: id });
  }, [platform]);
  const conversation = useVoiceConversation({
    capture: port,
    creditWindow: INTERVIEW_AUDIO_CREDIT_WINDOW,
    scope: conversationId,
    tts: platform,
    stopTts,
  });
  const { capture, stopSpeech, ttsFailure, dismissTtsFailure } = conversation;
  const stopCapture = capture.stop;

  /**
   * 结束一段语音会话：先同步停本地朗读与主进程合成，再释放麦克风。
   * 传入的是「要结束的那段会话」，与当前渲染的绑定可以不同。
   */
  const endSession = useCallback(
    async (id: string) => {
      stopSpeech(id);
      await stopCapture();
    },
    [stopCapture, stopSpeech],
  );

  const bindingRef = useRef<VoiceBinding>({ conversationId, role });
  useEffect(() => {
    const prior = bindingRef.current;
    if (prior.conversationId === conversationId && prior.role === role) return;
    bindingRef.current = { conversationId, role };
    // 上一段会话的合成失败与这段无关，不能带着它进入新会话的提示区。
    dismissTtsFailure();
    // 绑定换了就等于上一段语音会话结束：不把同一条媒体流静默接到另一个会话。
    void endSession(prior.conversationId);
  }, [conversationId, dismissTtsFailure, endSession, role]);

  const stop = useCallback(() => endSession(conversationId), [conversationId, endSession]);
  const stopSpeechForActive = useCallback(
    () => stopSpeech(conversationId),
    [conversationId, stopSpeech],
  );

  return {
    active: capture.active,
    starting: capture.starting,
    level: capture.level,
    levels: capture.levels,
    error: capture.error,
    modelFailure: capture.modelFailure,
    needsSignIn: capture.needsSignIn,
    needsModelSetup: capture.needsModelSetup,
    toggle: capture.toggle,
    start: capture.start,
    stopSpeech: stopSpeechForActive,
    stop,
    ttsFailure,
    dismissTtsFailure,
  };
}
