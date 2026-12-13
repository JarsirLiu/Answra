import type { DesktopBridge } from "@answra/shared";
import { useEffect, useState } from "react";
import { SurfaceButton } from "../components/controls/SurfaceButton";
import { PanelShell } from "../components/panels/PanelShell";
import { InterviewTextChatPanel } from "../interview/chat/InterviewTextChatPanel";
import { InterviewIntakePanel } from "../interview/intake/InterviewIntakePanel";
import { InterviewOnboardingPanel } from "../interview/onboarding/InterviewOnboardingPanel";
import type { InterviewFeatureHandle } from "./useInterviewFeature";
import "../interview/onboarding/onboarding.css";

interface InterviewFeaturePanelProps {
  platform: DesktopBridge | undefined;
  /** 会话、阶段、子模式与语音宿主都来自窗口根；面板只做投影，不持有采集。 */
  feature: InterviewFeatureHandle;
  onClose: () => void;
  /** 本地模型可用时传入：登录失败提示里给出「配置本地模型」替代路径。 */
  onConfigureModel?: () => void;
}

/** 面试入口：引导 → 制作分身（口语对话）→ 演练/辅助，阶段由窗口根判定。 */
export function InterviewFeaturePanel({
  platform,
  feature,
  onClose,
  onConfigureModel,
}: InterviewFeaturePanelProps) {
  /** 显式开始演练失败不阻断进入演练，但必须让用户看到失败原因。 */
  const [startupNotice, setStartupNotice] = useState<string>();
  const {
    mode,
    setMode,
    conversationId,
    sessions,
    voice,
    onboarding,
    stage,
    startingRehearsal,
    beginningRehearsal,
    startRehearsal,
    beginRehearsal,
  } = feature;
  const refreshHistory = sessions.refreshHistory;

  // 切到哪个子模式就预取哪个角色的历史；进入演练阶段才开始拉取。
  useEffect(() => {
    if (stage === "rehearsal") void refreshHistory(mode);
  }, [stage, mode, refreshHistory]);

  const history = sessions.history(mode);

  /**
   * 引导（制作分身）到演练的唯一接通点：停采集、记录阶段事实、建空会话。
   * 聊天面板等空会话建好才挂载；模型开场由对话区按钮在用户确认后触发。
   */
  async function handleStartRehearsal(): Promise<void> {
    setStartupNotice(undefined);
    try {
      const { beginFailure } = await startRehearsal();
      if (beginFailure !== undefined) {
        setStartupNotice(
          beginFailure instanceof Error ? beginFailure.message : "进入面试演练失败，请重试",
        );
      }
    } catch {
      // 阶段写入失败由 onboarding.error 呈现在资料页，页面保持可重试。
    }
  }

  if (
    onboarding.loading ||
    (onboarding.supported && onboarding.state === undefined && onboarding.error === undefined)
  ) {
    return <InterviewNotice message="正在读取面试引导…" onClose={onClose} />;
  }

  if (!onboarding.state) {
    return (
      <InterviewNotice
        message={onboarding.error ?? "当前版本不支持面试引导"}
        onClose={onClose}
        onRetry={onboarding.error === undefined ? undefined : onboarding.reload}
      />
    );
  }

  if (stage === "onboarding") {
    return (
      <InterviewOnboardingPanel
        error={onboarding.error}
        onAddProject={onboarding.addProject}
        onClose={onClose}
        onComplete={onboarding.complete}
        onImportResume={onboarding.importResume}
        onPickResume={onboarding.pickResume}
        onSkip={onboarding.skip}
        onUpdate={onboarding.update}
        state={onboarding.state}
      />
    );
  }

  if (stage === "rehearsal") {
    return (
      <InterviewTextChatPanel
        key={`${mode}:${conversationId}`}
        mode={mode}
        conversationId={conversationId}
        beginningRehearsal={beginningRehearsal}
        onBeginRehearsal={beginRehearsal}
        onClose={onClose}
        onModeChange={setMode}
        onConfigureModel={onConfigureModel}
        onNewConversation={async () => {
          await sessions.newConversation(mode);
        }}
        sessions={history.sessions}
        historyError={history.error}
        historyHasMore={history.nextCursor !== undefined}
        historyLoading={history.loadingMore}
        onHistoryOpen={() => void sessions.refreshHistory(mode)}
        onLoadMoreHistory={() => void sessions.loadMoreHistory(mode)}
        onResumeConversation={(id) => sessions.resumeConversation(mode, id)}
        onDeleteConversation={(id) => sessions.deleteConversation(mode, id)}
        startupNotice={startupNotice}
        onDismissStartupNotice={() => setStartupNotice(undefined)}
        platform={platform}
        voice={voice}
      />
    );
  }

  return (
    <InterviewIntakePanel
      error={onboarding.error}
      onClose={onClose}
      onConfigureModel={onConfigureModel}
      onReopenOnboarding={onboarding.reopen}
      onStartRehearsal={handleStartRehearsal}
      platform={platform}
      starting={startingRehearsal}
      voice={voice}
    />
  );
}

function InterviewNotice({
  message,
  onClose,
  onRetry,
}: {
  message: string;
  onClose: () => void;
  onRetry?: () => Promise<void>;
}) {
  return (
    <PanelShell title="面试分身" variant="interview" onClose={onClose}>
      <div className="interview-onboarding-notice" role="status">
        <p>{message}</p>
        {onRetry ? (
          <SurfaceButton onClick={() => void onRetry()} variant="primary">
            重新读取
          </SurfaceButton>
        ) : null}
      </div>
    </PanelShell>
  );
}
