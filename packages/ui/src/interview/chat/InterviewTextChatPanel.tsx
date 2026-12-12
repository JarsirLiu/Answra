/** 面试演练（语音输入器占底部）/辅助（文字输入框 + 麦克风）共用的对话页；消息流复用 ChatPanel。 */

import type { ConversationSessionSummary, DesktopBridge } from "@answra/shared";
import { Bot, Mic, MicOff, Square, User } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { IconButton } from "../../components/controls/IconButton";
import { SurfaceButton } from "../../components/controls/SurfaceButton";
import { ChatPanel } from "../../components/panels/ChatPanel";
import { ICON } from "../../tokens";
import { createReferenceOutput, useTtsPlayback } from "../../tts/useTtsPlayback";
import {
  INTERVIEW_INPUT_LEVEL_GAIN,
  INTERVIEW_INPUT_LEVEL_WINDOW,
  useInterviewMicrophone,
} from "../voice/useInterviewMicrophone";
import { type InterviewTextChatMode, useInterviewTextChat } from "./useInterviewTextChat";
import "./chat.css";

export type { InterviewTextChatMode } from "./useInterviewTextChat";

interface InterviewTextChatPanelProps {
  platform: DesktopBridge | undefined;
  mode: InterviewTextChatMode;
  onClose: () => void;
  onModeChange: (mode: InterviewTextChatMode) => void;
  /** 本地模型可用时传入：登录失败提示里给出「配置本地模型」替代路径。 */
  onConfigureModel?: () => void;
  /** 当前子模式的活动会话 ID；由面试会话 owner 提供。 */
  conversationId: string;
  /** 新建会话：owner 生成新 ID 并由 Agent 打开，演练会重新开场。 */
  onNewConversation: () => Promise<void>;
  /** 当前子模式的历史会话；由 owner 按角色分页，两个模式不混列。 */
  sessions: readonly ConversationSessionSummary[];
  historyError?: string;
  historyHasMore: boolean;
  historyLoading: boolean;
  onHistoryOpen: () => void;
  onLoadMoreHistory: () => void;
  onResumeConversation: (conversationId: string) => void;
  onDeleteConversation: (conversationId: string) => Promise<void>;
  /** 引导阶段「开始面试演练」失败时的提示；失败不阻断进入面板，用户可点麦克风重试。 */
  startupNotice?: string;
  onDismissStartupNotice?: () => void;
}

/** 波形槽位固定且顺序稳定，预生成稳定 key，避免用数组下标做元素身份。 */
const WAVE_BAR_KEYS = Array.from(
  { length: INTERVIEW_INPUT_LEVEL_WINDOW },
  (_, index) => `wave-${index}`,
);

/** 真实 RMS 经显示增益后映射到槽位高度；静默槽位就是 0，不再另画一条说明文字。 */
function waveBarHeight(level: number): string {
  return `${Math.round(Math.min(1, level * INTERVIEW_INPUT_LEVEL_GAIN) * 100)}%`;
}

const COPY = {
  rehearsal: { title: "面试演练" },
  assist: {
    placeholder: "说出面试官的问题，或输入文字获取回答建议…",
    title: "面试辅助",
  },
} as const;

export function InterviewTextChatPanel({
  platform,
  mode,
  conversationId,
  onClose,
  onModeChange,
  onConfigureModel,
  onNewConversation,
  sessions,
  historyError,
  historyHasMore,
  historyLoading,
  onHistoryOpen,
  onLoadMoreHistory,
  onResumeConversation,
  onDeleteConversation,
  startupNotice,
  onDismissStartupNotice,
}: InterviewTextChatPanelProps) {
  // 麦克风必须先启动：它提供与采集共享时钟的参考总线，TTS 播放要接进去才能估算回声。
  const microphone = useInterviewMicrophone(platform, conversationId, mode);
  const attachOutput = useMemo(
    () => createReferenceOutput(microphone.reference),
    [microphone.reference],
  );
  const {
    stop: stopPlayback,
    failure: ttsFailure,
    dismissFailure,
  } = useTtsPlayback(platform, undefined, attachOutput);
  const stopSpeech = useCallback(
    (id: string) => {
      // stopTts 要等 IPC 回包才生效，开麦不能等：先同步停本地播放，再让主进程停合成。
      stopPlayback();
      platform?.stopTts?.({ conversationId: id });
    },
    [platform, stopPlayback],
  );
  const chat = useInterviewTextChat(platform, mode, conversationId, stopSpeech);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [actionError, setActionError] = useState<string>();

  function toggleMicrophone(): void {
    // 开麦即打断当前朗读；辅助不自动发声，本地 stop 仍是幂等的。
    if (!microphone.active) stopSpeech(conversationId);
    microphone.toggle();
  }

  function toggleRehearsalMicrophone(): void {
    // 演练是持续监听：波形右边的麦克风就是中断键，停监听同时收掉当前回复。
    // chat.cancel 内部会先停本地朗读；重新开麦时仍走原来的开麦打断路径。
    if (microphone.active) chat.cancel();
    else stopSpeech(conversationId);
    microphone.toggle();
  }

  const headerAction = (
    <div className="interview-mode-actions">
      {/* 辅助保留文字输入，麦克风仍在 header；演练的麦克风放到底部语音条。 */}
      {mode === "assist" ? (
        <>
          <IconButton
            aria-pressed={microphone.active}
            disabled={microphone.starting}
            icon={microphone.active ? MicOff : Mic}
            label={microphone.active ? "停止语音输入" : "开始语音输入"}
            onClick={toggleMicrophone}
            size="sm"
            variant="quiet"
          />
          {microphone.active ? (
            <span aria-hidden="true" className="interview-mic-level">
              <span style={{ width: `${Math.round(microphone.level * 100)}%` }} />
            </span>
          ) : null}
        </>
      ) : null}
      {/* 演练隐藏了输入框，停止回复的入口必须单独保留在 header。 */}
      {mode === "rehearsal" && chat.activeTurnId ? (
        <IconButton
          icon={Square}
          label="停止回复"
          onClick={chat.cancel}
          size="sm"
          variant="quiet"
        />
      ) : null}
      <fieldset aria-label="面试模式" className="interview-mode-switch">
        <SurfaceButton
          aria-label="面试官模式：面试演练"
          aria-pressed={mode === "rehearsal"}
          className="interview-mode-option"
          onClick={() => onModeChange("rehearsal")}
          size="sm"
        >
          <Bot size={ICON} />
          演练
        </SurfaceButton>
        <SurfaceButton
          aria-label="候选者模式：面试辅助"
          aria-pressed={mode === "assist"}
          className="interview-mode-option"
          onClick={() => onModeChange("assist")}
          size="sm"
        >
          <User size={ICON} />
          辅助
        </SurfaceButton>
      </fieldset>
    </div>
  );

  // 语音启动的门禁失败是最近一次用户动作的结果，优先于文本会话里残留的错误。
  const visibleError = microphone.error ?? chat.error;
  const needsSignIn = microphone.modelFailure ? microphone.needsSignIn : chat.needsSignIn;
  const needsModelSetup = microphone.modelFailure
    ? microphone.needsModelSetup
    : chat.needsModelSetup;

  // 演练底部输入框位置只有一条常驻波形和右侧中断按钮：麦克风是唯一的开始动作。
  const voiceComposer =
    mode === "rehearsal" ? (
      <div className="interview-voice-composer input-surface">
        {chat.messages.length === 0 && !chat.opening && !microphone.active ? (
          <span className="interview-voice-hint">点击麦克风开始演练</span>
        ) : null}
        <div aria-label="麦克风实时音量" className="interview-audio-wave" role="img">
          {Array.from({ length: INTERVIEW_INPUT_LEVEL_WINDOW }, (_, index) => {
            const offset = INTERVIEW_INPUT_LEVEL_WINDOW - microphone.levels.length;
            const level = index < offset ? 0 : (microphone.levels[index - offset] ?? 0);
            return (
              <span
                aria-hidden="true"
                className="interview-audio-wave-bar"
                key={WAVE_BAR_KEYS[index]}
                style={{ height: waveBarHeight(level) }}
              />
            );
          })}
        </div>
        {/* 持续监听中随时点这里中断：停下来才能和面试官对话。 */}
        <IconButton
          aria-pressed={microphone.active}
          disabled={microphone.starting}
          icon={microphone.active ? MicOff : Mic}
          label={microphone.active ? "停止监听（中断对话）" : "开始监听"}
          onClick={toggleRehearsalMicrophone}
          size="md"
          variant="quiet"
        />
      </div>
    ) : undefined;

  function handleClear(): void {
    setActionError(undefined);
    void chat
      .clear()
      .catch((error: unknown) =>
        setActionError(error instanceof Error ? error.message : "清空失败，请稍后再试"),
      );
  }

  function handleNew(): void {
    setActionError(undefined);
    void onNewConversation().catch((error: unknown) =>
      setActionError(error instanceof Error ? error.message : "新建会话失败，请稍后再试"),
    );
  }

  const noticeText = actionError ?? ttsFailure ?? startupNotice;
  const notice =
    noticeText !== undefined ? (
      <div className="interview-tts-notice" role="status">
        <span>{noticeText}</span>
        <SurfaceButton
          onClick={() => {
            setActionError(undefined);
            dismissFailure();
            onDismissStartupNotice?.();
          }}
          size="sm"
          variant="quiet"
        >
          知道了
        </SurfaceButton>
      </div>
    ) : undefined;

  return (
    <ChatPanel
      attachments={[]}
      bridge={platform}
      draft={chat.draft}
      error={visibleError}
      fileInputRef={fileInputRef}
      headerAction={headerAction}
      inputLabel="输入消息"
      messages={chat.messages}
      notice={notice}
      onAloud={
        mode === "rehearsal" && platform?.speakTts
          ? (messageId, text) => {
              void platform.speakTts?.({ messageId, text });
            }
          : undefined
      }
      onAttachmentChange={() => undefined}
      onAttachmentRemove={() => undefined}
      onCancel={chat.cancel}
      onClear={platform?.clearInterviewConversation ? handleClear : undefined}
      clearDisabledReason={
        chat.activeTurnId
          ? "回复完成后才能清空"
          : chat.messages.length === 0
            ? "暂无可清空的对话"
            : undefined
      }
      historyError={historyError}
      historyHasMore={historyHasMore}
      historyLoading={historyLoading}
      sessions={sessions}
      activeConversationId={conversationId}
      onDeleteConversation={onDeleteConversation}
      onHistoryOpen={onHistoryOpen}
      onLoadMoreHistory={onLoadMoreHistory}
      onNewConversation={platform?.newInterviewConversation ? handleNew : undefined}
      onResumeConversation={onResumeConversation}
      onClose={onClose}
      onSignIn={needsSignIn ? () => void chat.signIn() : undefined}
      onConfigureModel={needsSignIn || needsModelSetup ? onConfigureModel : undefined}
      onDraftChange={chat.setDraft}
      onSend={() => {
        void chat.send().catch(() => undefined);
      }}
      placeholder={mode === "assist" ? COPY.assist.placeholder : undefined}
      sending={chat.opening || (chat.sendPending && !chat.activeMessageId)}
      showAttachments={false}
      showComposer={mode === "assist"}
      stealth={false}
      streaming={Boolean(chat.activeMessageId)}
      title={COPY[mode].title}
      variant="interview"
      voiceComposer={voiceComposer}
    />
  );
}
