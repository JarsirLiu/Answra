import type { DesktopBridge } from "@answra/shared";
import { useEffect, useState } from "react";
import { SurfaceButton } from "../components/controls/SurfaceButton";
import { PanelShell } from "../components/panels/PanelShell";
import {
  type InterviewTextChatMode,
  InterviewTextChatPanel,
} from "../interview/chat/InterviewTextChatPanel";
import { InterviewIntakePanel } from "../interview/intake/InterviewIntakePanel";
import { InterviewOnboardingPanel } from "../interview/onboarding/InterviewOnboardingPanel";
import { useInterviewOnboarding } from "../interview/onboarding/useInterviewOnboarding";
import { useInterviewSessions } from "./useInterviewSessions";
import "../interview/onboarding/onboarding.css";

interface InterviewFeaturePanelProps {
  platform: DesktopBridge | undefined;
  onClose: () => void;
  /** 本地模型可用时传入：登录失败提示里给出「配置本地模型」替代路径。 */
  onConfigureModel?: () => void;
}

/** 面试入口：未完成时显示引导；完成后先进制作分身，点「开始面试演练」才进演练/辅助。 */
export function InterviewFeaturePanel({
  platform,
  onClose,
  onConfigureModel,
}: InterviewFeaturePanelProps) {
  const onboarding = useInterviewOnboarding(platform);
  const [mode, setMode] = useState<InterviewTextChatMode>("rehearsal");
  /** 阶段事实已写入、会话尚未开始时仍停在制作分身，避免聊天面板先挂载读到空快照。 */
  const [startingRehearsal, setStartingRehearsal] = useState(false);
  /** 显式开场失败不阻断进入演练，但必须让用户看到失败原因。 */
  const [startupNotice, setStartupNotice] = useState<string>();
  const sessions = useInterviewSessions(platform);
  const refreshHistory = sessions.refreshHistory;
  // 引导阶段还没有演练面板，不为了历史列表提前拉起 Agent worker。
  const historyActive = Boolean(onboarding.state?.rehearsalStartedAt);

  // 切到哪个子模式就预取哪个角色的历史；打开历史面板时还会再刷新一次。
  useEffect(() => {
    if (historyActive) void refreshHistory(mode);
  }, [historyActive, mode, refreshHistory]);

  const history = sessions.history(mode);

  /**
   * 引导（制作分身）到演练的唯一接通点：先记录阶段事实，再显式开始演练会话。
   * 聊天面板要等 begin 完成后才挂载，否则 open 可能读到空快照而丢掉开场。
   */
  async function startRehearsal(): Promise<void> {
    setStartingRehearsal(true);
    setStartupNotice(undefined);
    try {
      await onboarding.startRehearsal();
      // 开场失败不回退阶段：演练面板仍可打开，用户可用麦克风重试。
      await sessions.beginRehearsal().catch((error: unknown) => {
        setStartupNotice(
          error instanceof Error ? error.message : "开始面试演练失败，可点麦克风重试",
        );
      });
    } finally {
      setStartingRehearsal(false);
    }
  }

  if (onboarding.loading) {
    return <InterviewNotice message="正在读取面试引导…" onClose={onClose} />;
  }

  if (onboarding.error && !onboarding.state) {
    return (
      <InterviewNotice message={onboarding.error} onClose={onClose} onRetry={onboarding.reload} />
    );
  }

  if (onboarding.state?.status === "pending") {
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

  if (onboarding.state?.rehearsalStartedAt && !startingRehearsal) {
    return (
      <InterviewTextChatPanel
        key={`${mode}:${sessions.activeId(mode)}`}
        mode={mode}
        conversationId={sessions.activeId(mode)}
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
        onResumeConversation={(conversationId) => sessions.resumeConversation(mode, conversationId)}
        onDeleteConversation={(conversationId) => sessions.deleteConversation(mode, conversationId)}
        startupNotice={startupNotice}
        onDismissStartupNotice={() => setStartupNotice(undefined)}
        platform={platform}
      />
    );
  }

  if (onboarding.state) {
    return (
      <InterviewIntakePanel
        error={onboarding.error}
        onClose={onClose}
        onConfigureModel={onConfigureModel}
        onReopenOnboarding={onboarding.reopen}
        onStartRehearsal={startRehearsal}
        platform={platform}
      />
    );
  }

  return <InterviewNotice message="当前版本不支持面试引导" onClose={onClose} />;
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
