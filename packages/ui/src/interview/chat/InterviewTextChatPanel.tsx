/** 面试演练（纯语音）/辅助（语音输入、文本回复）共用的对话页；消息流复用 ChatPanel。 */

import type { DesktopBridge } from "@answra/shared";
import { ActiveInterviewAssistConversationId, ActiveInterviewConversationId } from "@answra/shared";
import { Bot, Mic, MicOff, Square, User } from "lucide-react";
import { useCallback, useRef } from "react";
import { IconButton } from "../../components/controls/IconButton";
import { SurfaceButton } from "../../components/controls/SurfaceButton";
import { ChatPanel } from "../../components/panels/ChatPanel";
import { ICON } from "../../tokens";
import { useTtsPlayback } from "../../tts/useTtsPlayback";
import { useInterviewMicrophone } from "../voice/useInterviewMicrophone";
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
  onClose,
  onModeChange,
  onConfigureModel,
}: InterviewTextChatPanelProps) {
  const { stop: stopPlayback, failure: ttsFailure, dismissFailure } = useTtsPlayback(platform);
  const stopSpeech = useCallback(
    (id: string) => {
      // stopTts 要等 IPC 回包才生效，开麦不能等：先同步停本地播放，再让主进程停合成。
      stopPlayback();
      platform?.stopTts?.({ conversationId: id });
    },
    [platform, stopPlayback],
  );
  const chat = useInterviewTextChat(platform, mode, stopSpeech);
  const microphoneConversationId =
    mode === "rehearsal" ? ActiveInterviewConversationId : ActiveInterviewAssistConversationId;
  const microphone = useInterviewMicrophone(platform, microphoneConversationId);
  const fileInputRef = useRef<HTMLInputElement>(null);

  function toggleMicrophone(): void {
    // 开麦即打断当前朗读；辅助不自动发声，本地 stop 仍是幂等的。
    if (!microphone.active) stopSpeech(microphoneConversationId);
    microphone.toggle();
  }

  const headerAction = (
    <div className="interview-mode-actions">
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

  const notice = ttsFailure ? (
    <div className="interview-tts-notice" role="status">
      <span>{ttsFailure}</span>
      <SurfaceButton onClick={dismissFailure} size="sm" variant="quiet">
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
    />
  );
}
