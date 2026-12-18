/** 面试演练（语音输入器占底部）/辅助（文字输入框 + 麦克风）共用的对话页；消息流复用 ChatPanel。 */

import type {
  ConversationSessionSummary,
  DesktopBridge,
  InterviewChatOpenResult,
} from "@answra/shared";
import { Bot, Square, User } from "lucide-react";
import { useRef, useState } from "react";
import { IconButton } from "../../components/controls/IconButton";
import { SurfaceButton } from "../../components/controls/SurfaceButton";
import { ChatPanel } from "../../components/panels/ChatPanel";
import { interviewComposerPhase } from "../../components/panels/composerAction";
import { ICON } from "../../tokens";
import { MicrophoneButton } from "../voice/MicrophoneButton";
import type { InterviewVoiceHandle } from "../voice/useInterviewVoice";
import { VoiceComposer } from "../voice/VoiceComposer";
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
  /** 窗口根持有的语音宿主：面板只读它的快照，不自己建采集或播放。 */
  voice: InterviewVoiceHandle;
  /** 空会话的显式开始：面板负责在同一手势里开麦，窗口根负责提交模型开场。 */
  onBeginRehearsal?: () => Promise<InterviewChatOpenResult>;
  /** 开场提交中：按钮防重复并显示进度，不改变采集状态。 */
  beginningRehearsal?: boolean;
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
  voice,
  onBeginRehearsal,
  beginningRehearsal = false,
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
  const chat = useInterviewTextChat(platform, mode, conversationId, voice.stopSpeech);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [actionError, setActionError] = useState<string>();

  function toggleMicrophone(): void {
    // 开麦即打断当前朗读；辅助不自动发声，本地 stop 仍是幂等的。
    if (!voice.active) voice.stopSpeech();
    voice.toggle();
  }

  function toggleRehearsalMicrophone(): void {
    // 演练是持续监听：波形右边的麦克风就是中断键，停监听同时收掉当前回复。
    // chat.cancel 内部会先停本地朗读；重新开麦时仍走原来的开麦打断路径。
    if (voice.active) chat.cancel();
    else voice.stopSpeech();
    voice.toggle();
  }

  async function handleBeginRehearsal(): Promise<void> {
    if (!onBeginRehearsal || voice.active || voice.starting || beginningRehearsal) return;
    setActionError(undefined);
    // getUserMedia 与宿主会话申请必须在点击手势内发起，所以先同步启动采集再等模型开场。
    const capture = voice.start();
    try {
      const result = await onBeginRehearsal();
      await chat.applyBegin(result.snapshot);
      await capture;
    } catch (error) {
      // 开场失败时不能留一段没有对话的空监听；按钮保留给用户重试。
      await voice.stop();
      setActionError(error instanceof Error ? error.message : "开始面试演练失败，请重试");
    }
  }

  // 空会话的中间态必须由用户确认：进门不请求模型，也不打开麦克风。
  const showStartButton =
    mode === "rehearsal" &&
    onBeginRehearsal !== undefined &&
    !chat.opening &&
    chat.messages.length === 0 &&
    !chat.activeTurnId &&
    !voice.active;
  const emptyState = showStartButton ? (
    <div className="interview-start-rehearsal">
      <SurfaceButton
        disabled={voice.starting || beginningRehearsal}
        onClick={() => void handleBeginRehearsal()}
        size="lg"
        variant="primary"
      >
        {voice.starting || beginningRehearsal ? "正在开始…" : "开始面试演练"}
      </SurfaceButton>
    </div>
  ) : undefined;

  const headerAction = (
    <div className="interview-mode-actions">
      {/* 辅助保留文字输入，麦克风仍在 header；演练的麦克风放到底部语音条。 */}
      {mode === "assist" ? (
        <>
          <MicrophoneButton
            active={voice.active}
            disabled={voice.starting}
            offLabel="开始语音输入"
            onLabel="停止语音输入"
            onClick={toggleMicrophone}
          />
          {voice.active ? (
            <span aria-hidden="true" className="interview-mic-level">
              <span style={{ width: `${Math.round(voice.level * 100)}%` }} />
            </span>
          ) : null}
        </>
      ) : null}
      {/* 演练隐藏了输入框，停止回复的入口必须单独保留在 header。 */}
      {mode === "rehearsal" && chat.activeTurnId ? (
        <IconButton
          icon={Square}
          iconProps={{ fill: "currentColor" }}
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
  const visibleError = voice.error ?? chat.error;
  const needsSignIn = voice.modelFailure ? voice.needsSignIn : chat.needsSignIn;
  const needsModelSetup = voice.modelFailure ? voice.needsModelSetup : chat.needsModelSetup;

  // 演练底部输入框位置只有一条常驻波形和右侧中断按钮：麦克风是唯一的开始动作。
  const voiceComposer =
    mode === "rehearsal" ? (
      <VoiceComposer
        active={voice.active}
        hint={
          !showStartButton && chat.messages.length === 0 && !chat.opening && !voice.active
            ? "点击麦克风开始演练"
            : undefined
        }
        levels={voice.levels}
        offLabel="开始监听"
        onLabel="停止监听（中断对话）"
        onToggle={toggleRehearsalMicrophone}
        starting={voice.starting}
      />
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

  const noticeText = actionError ?? voice.ttsFailure ?? startupNotice;
  const notice =
    noticeText !== undefined ? (
      <div className="interview-tts-notice" role="status">
        <span>{noticeText}</span>
        <SurfaceButton
          onClick={() => {
            setActionError(undefined);
            voice.dismissTtsFailure();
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
      emptyState={emptyState}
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
      composerPhase={interviewComposerPhase({
        opening: chat.opening,
        sendPending: chat.sendPending,
        activeTurnId: chat.activeTurnId,
      })}
      showAttachments={false}
      showComposer={mode === "assist"}
      stealth={false}
      title={COPY[mode].title}
      variant="interview"
      voiceComposer={voiceComposer}
    />
  );
}
