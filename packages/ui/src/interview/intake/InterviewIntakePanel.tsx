/** 制作面试分身：口语对话为主、键盘输入随时可切，资料足够时由用户点击进入演练。 */

import type { DesktopBridge } from "@answra/shared";
import { Keyboard, Mic } from "lucide-react";
import { useRef, useState } from "react";
import { IconButton } from "../../components/controls/IconButton";
import { SurfaceButton } from "../../components/controls/SurfaceButton";
import { ChatPanel } from "../../components/panels/ChatPanel";
import { interviewComposerPhase } from "../../components/panels/composerAction";
import type { InterviewVoiceHandle } from "../voice/useInterviewVoice";
import { VoiceComposer } from "../voice/VoiceComposer";
import { useInterviewIntake } from "./useInterviewIntake";

interface InterviewIntakePanelProps {
  platform: DesktopBridge | undefined;
  /** 窗口根持有的语音宿主：面板只读快照，关面板也不会停。 */
  voice: InterviewVoiceHandle;
  /** 正在切到演练：按钮禁用，页面保持资料态直到 begin 完成。 */
  starting: boolean;
  onClose: () => void;
  /** 用户显式进入演练；切换不由模型解析自然语言决定。 */
  onStartRehearsal: () => Promise<void>;
  onReopenOnboarding: () => Promise<void>;
  /** 未登录/未配置模型时给出真实的配置入口，与登录按钮并列。 */
  onConfigureModel?: () => void;
  /** 引导状态读写失败；与对话自身的错误互斥展示。 */
  error?: string;
}

export function InterviewIntakePanel({
  platform,
  voice,
  starting,
  onClose,
  onStartRehearsal,
  onReopenOnboarding,
  onConfigureModel,
  error,
}: InterviewIntakePanelProps) {
  const intake = useInterviewIntake(platform);
  const fileInputRef = useRef<HTMLInputElement>(null);
  /** 默认语音对话；需要打字时切键盘，切走语音态会先停采集。 */
  const [composer, setComposer] = useState<"voice" | "text">("voice");

  function toggleComposer(): void {
    if (composer === "voice" && voice.active) void voice.stop();
    setComposer(composer === "voice" ? "text" : "voice");
  }

  function toggleVoice(): void {
    // 开麦前先收掉当前朗读；停麦时也同步收掉，避免朗读和采集同时占着。
    voice.stopSpeech();
    voice.toggle();
  }

  // 语音启动的门禁失败优先于会话里残留的错误，两者都走同一条「文案 + 动作」呈现。
  const visibleError = voice.error ?? intake.error ?? error;
  const needsSignIn = voice.modelFailure ? voice.needsSignIn : intake.needsSignIn;
  const needsModelSetup = voice.modelFailure ? voice.needsModelSetup : intake.needsModelSetup;

  const headerAction = (
    <>
      <IconButton
        icon={composer === "voice" ? Keyboard : Mic}
        label={composer === "voice" ? "用键盘输入" : "用语音输入"}
        onClick={toggleComposer}
        size="sm"
        variant="quiet"
      />
      {intake.error && intake.messages.length === 0 && !needsSignIn && !needsModelSetup ? (
        <SurfaceButton onClick={intake.retryOpen} variant="quiet">
          重试
        </SurfaceButton>
      ) : null}
      <SurfaceButton
        onClick={() => {
          void onReopenOnboarding().catch(() => undefined);
        }}
        variant="quiet"
      >
        资料
      </SurfaceButton>
      <SurfaceButton
        disabled={intake.opening || starting}
        onClick={() => void onStartRehearsal()}
        variant="primary"
      >
        开始面试演练
      </SurfaceButton>
    </>
  );

  const voiceComposer =
    composer === "voice" ? (
      <VoiceComposer
        active={voice.active}
        hint={
          intake.messages.length === 0 && !intake.opening && !voice.active
            ? "点击麦克风，直接聊聊你的经历"
            : undefined
        }
        levels={voice.levels}
        offLabel="开始语音对话"
        onLabel="停止语音对话"
        onToggle={toggleVoice}
        starting={voice.starting}
      />
    ) : undefined;

  const notice =
    voice.ttsFailure === undefined ? undefined : (
      <div className="interview-tts-notice" role="status">
        <span>{voice.ttsFailure}</span>
        <SurfaceButton onClick={voice.dismissTtsFailure} size="sm" variant="quiet">
          知道了
        </SurfaceButton>
      </div>
    );

  return (
    <ChatPanel
      attachments={intake.attachments}
      bridge={platform}
      draft={intake.draft}
      error={visibleError}
      fileInputRef={fileInputRef}
      headerAction={headerAction}
      inputLabel="输入消息"
      messages={intake.messages}
      notice={notice}
      onAttachmentChange={(file) => {
        if (file) intake.addAttachment(file);
      }}
      onAttachmentRemove={intake.removeAttachment}
      onCancel={intake.cancel}
      onClose={onClose}
      onConfigureModel={needsSignIn || needsModelSetup ? onConfigureModel : undefined}
      onSignIn={needsSignIn ? () => void intake.signIn() : undefined}
      onDraftChange={intake.setDraft}
      onSend={() => {
        void intake.send().catch(() => undefined);
      }}
      placeholder="说点什么，或输入你的经历…"
      composerPhase={interviewComposerPhase({
        opening: intake.opening,
        sendPending: intake.sendPending,
        activeTurnId: intake.activeTurnId,
      })}
      showComposer={composer === "text"}
      stealth={false}
      title="制作面试分身"
      variant="interview"
      voiceComposer={voiceComposer}
    />
  );
}
