import type { AgentConnectionState, ConversationSnapshot, DesktopBridge } from "@answra/shared";
import {
  AUTH_REQUIRED_NOTICE,
  isAgentServiceDisconnectedError,
  isAuthRequiredError,
} from "@answra/shared";
import { type ChangeEvent, type RefObject, useEffect, useMemo, useState } from "react";
import { AGENT_SERVICE_UNAVAILABLE_NOTICE } from "../components/chat";
import { type ChatAttachment, ChatPanel } from "../components/panels/ChatPanel";
import { activityFromConversation, type ConversationActivity } from "../pet/petView";
import { useChatSessions } from "./useChatSessions";
import { useGeneralChat } from "./useConversationChat";

interface ChatFeaturePanelProps {
  visible: boolean;
  bridge: DesktopBridge | undefined;
  signedIn: boolean;
  stealth: boolean;
  connection?: AgentConnectionState;
  attachments: ChatAttachment[];
  draft: string;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onDraftChange: (draft: string) => void;
  onAttachmentChange: (event: ChangeEvent<HTMLInputElement> | File | null) => void;
  onAttachmentsChange: (attachments: ChatAttachment[]) => void;
  onAttachmentRemove: (id: string) => void;
  onConversationCleared: (conversationId: string) => Promise<ConversationSnapshot>;
  onClose: () => void;
  onVote: (vote: "up" | "down" | null) => void;
  onSent: () => void;
  /** 上报会话活动投影；桌宠据此展示工作状态，不上提 store。 */
  onActivity?: (activity: ConversationActivity) => void;
  /** 本地模型可用时传入：登录失败提示里给出「配置本地模型」替代路径。 */
  onConfigureModel?: () => void;
}

/** Owns general chat state so answer-profile composition can omit this feature module. */
export function ChatFeaturePanel({
  visible,
  bridge,
  signedIn,
  stealth,
  connection,
  attachments,
  draft,
  fileInputRef,
  onDraftChange,
  onAttachmentChange,
  onAttachmentsChange,
  onAttachmentRemove,
  onConversationCleared,
  onClose,
  onVote,
  onSent,
  onActivity,
  onConfigureModel,
}: ChatFeaturePanelProps) {
  const sessions = useChatSessions(bridge);
  const conversation = useGeneralChat(bridge, sessions.activeConversationId);
  const [failure, setFailure] = useState<{ message: string; needsSignIn: boolean }>();
  // 依赖逐字段列出：会话句柄每次渲染都是新对象，直接依赖它会让上报变成无限循环。
  const activity = useMemo(
    () =>
      activityFromConversation({
        activeTurnId: conversation.activeTurnId,
        activeMessageId: conversation.activeMessageId,
        sendPending: conversation.sendPending,
        queued: conversation.queued,
        replyError: conversation.replyError,
        messages: conversation.messages,
      }),
    [
      conversation.activeTurnId,
      conversation.activeMessageId,
      conversation.sendPending,
      conversation.queued,
      conversation.replyError,
      conversation.messages,
    ],
  );
  useEffect(() => {
    onActivity?.(activity);
  }, [activity, onActivity]);
  useEffect(() => {
    if (signedIn) setFailure(undefined);
  }, [signedIn]);
  useEffect(() => {
    if (connection?.status !== "reconnecting" && connection?.status !== "unavailable") return;
    // 链路断开只清理已过期的失败原因；消息视图保留，发送态由等待者收口结束。
    setFailure(undefined);
    conversation.abortPendingWaits();
  }, [connection?.status, conversation.abortPendingWaits]);

  function signIn(): void {
    const pending = bridge?.loginAccount?.();
    if (!pending) return;
    void pending
      .then((result) => {
        if (!result.opened) {
          setFailure({ message: result.error ?? "无法打开授权页", needsSignIn: true });
        }
      })
      .catch((error: unknown) => {
        setFailure({
          message: error instanceof Error ? error.message : "登录失败",
          needsSignIn: true,
        });
      });
  }

  function send(): void {
    const sentDraft = draft;
    const sentAttachments = attachments;
    setFailure(undefined);
    void conversation
      .send(sentDraft, sentAttachments, undefined, () => {
        onDraftChange("");
        onAttachmentsChange([]);
      })
      .then(onSent)
      .catch((error: unknown) => {
        if (isAgentServiceDisconnectedError(error)) {
          setFailure({ message: AGENT_SERVICE_UNAVAILABLE_NOTICE, needsSignIn: false });
          return;
        }
        setFailure(
          isAuthRequiredError(error)
            ? { message: AUTH_REQUIRED_NOTICE, needsSignIn: true }
            : { message: error instanceof Error ? error.message : "发送失败", needsSignIn: false },
        );
      });
  }

  async function clearConversation(): Promise<void> {
    if (!bridge?.clearConversationMessages) return;
    try {
      const snapshot = await onConversationCleared(sessions.activeConversationId);
      conversation.clearMessages();
      await conversation.reconcileSnapshot(snapshot);
      setFailure(undefined);
    } catch {
      // FloatingBarApp has already shown the shared clear failure notice.
    }
  }

  async function startNewConversation(): Promise<void> {
    setFailure(undefined);
    try {
      await sessions.newConversation();
      conversation.clearMessages();
    } catch (cause) {
      setFailure({
        message: cause instanceof Error ? cause.message : "新建会话失败",
        needsSignIn: false,
      });
    }
  }

  function resumeConversation(conversationId: string): void {
    setFailure(undefined);
    conversation.clearMessages();
    sessions.resumeConversation(conversationId);
  }

  async function deleteConversation(conversationId: string): Promise<void> {
    // 删除正在回复的当前会话会让活动 Turn 失去落账目标；其它会话不受影响。
    if (
      conversationId === sessions.activeConversationId &&
      conversation.activeTurnId !== undefined
    ) {
      setFailure({ message: "回复完成后才能删除当前会话", needsSignIn: false });
      return;
    }
    setFailure(undefined);
    const wasActive = conversationId === sessions.activeConversationId;
    try {
      await sessions.deleteConversation(conversationId);
      if (wasActive) conversation.clearMessages();
    } catch (cause) {
      setFailure({
        message: cause instanceof Error ? cause.message : "删除会话失败",
        needsSignIn: false,
      });
    }
  }

  const error = failure?.message ?? conversation.replyError;
  const needsSignIn = Boolean(failure?.needsSignIn) || isAuthRequiredError(conversation.replyError);
  if (!visible) return null;

  return (
    <ChatPanel
      bridge={bridge}
      stealth={stealth}
      attachments={attachments}
      draft={draft}
      error={error}
      fileInputRef={fileInputRef}
      connection={connection}
      contextCompaction={conversation.contextCompaction}
      compactionBoundaries={conversation.contextCompactionBoundaries}
      streaming={Boolean(conversation.activeMessageId)}
      sending={conversation.sendPending && !conversation.activeMessageId}
      retry={conversation.retry}
      thinkingMs={conversation.thinkingMs}
      messages={conversation.messages}
      onCancel={conversation.cancel}
      onAttachmentChange={onAttachmentChange}
      onAttachmentRemove={onAttachmentRemove}
      onClose={onClose}
      onDraftChange={onDraftChange}
      onSignIn={needsSignIn ? signIn : undefined}
      onConfigureModel={needsSignIn ? onConfigureModel : undefined}
      onVote={onVote}
      onSend={send}
      onClear={bridge?.clearConversationMessages ? () => void clearConversation() : undefined}
      clearDisabledReason={
        conversation.activeTurnId !== undefined
          ? "回复完成后才能清空"
          : conversation.messages.length === 0
            ? "暂无可清空的对话"
            : undefined
      }
      sessions={sessions.sessions}
      activeConversationId={sessions.activeConversationId}
      historyError={sessions.error}
      historyHasMore={sessions.hasMore}
      historyLoading={sessions.loadingMore}
      onLoadMoreHistory={() => void sessions.loadMore()}
      onNewConversation={() => void startNewConversation()}
      onResumeConversation={resumeConversation}
      onDeleteConversation={deleteConversation}
    />
  );
}
