import type {
  AgentConnectionState,
  ContextCompactionBoundary,
  ContextCompactionStatus,
  ConversationSessionSummary,
  DesktopBridge,
} from "@answra/shared";
import { LoaderCircle, X } from "lucide-react";
import { type ReactNode, type RefObject, useRef, useState } from "react";
import { ICON_SM } from "../../tokens";
import {
  AssistantMessage,
  CompactionBoundaryCard,
  ConnectionNotice,
  ContextCompactionNotice,
  formatConnectionNotice,
  MessageStream,
  ModelErrorNotice,
  RetryNotice,
} from "../chat";
import { mergeCompactionBoundaries } from "../chat/compactionBoundaries";
import {
  type ConversationRetry,
  type ConversationViewMessage,
  partsContentKey,
} from "../chat/conversationMessage";
import { SurfaceButton } from "../controls/SurfaceButton";
import { ChatHistoryPanel } from "./ChatHistoryPanel";
import { ConversationComposer } from "./ConversationComposer";
import { type ComposerPhase, withComposerContent } from "./composerAction";
import { PanelShell } from "./PanelShell";
import "../chat/conversation.css";
import "./ChatPanel.css";

export interface ChatAttachment {
  id: string;
  name: string;
  previewUrl: string;
}

/** 已提交但尚未落进 transcript 的本地用户消息投影（queued / steered）。 */
export interface ChatPendingPrompt {
  id: string;
  text: string;
  images: readonly { name: string; dataUrl: string }[];
}

interface ChatPanelProps {
  messages: ConversationViewMessage[];
  /** 排队或已插入下一步、但尚未在 transcript 落账的用户消息。 */
  pendingPrompts?: readonly ChatPendingPrompt[];
  draft: string;
  attachments: ChatAttachment[];
  fileInputRef: RefObject<HTMLInputElement | null>;
  title?: string;
  variant?: "chat" | "interview";
  inputLabel?: string;
  placeholder?: string;
  /** 纯语音模式不渲染输入框；停止回复的入口由调用方放在 header。 */
  showComposer?: boolean;
  /** 隐藏输入框时占据同一位置的语音输入器（如演练的语音条）。 */
  voiceComposer?: ReactNode;
  /** 空会话时在消息流中央渲染的占位动作；由调用方提供，面板不决定业务含义。 */
  emptyState?: ReactNode;
  showAttachments?: boolean;
  headerAction?: ReactNode;
  onDraftChange: (value: string) => void;
  onAttachmentChange: (file: File | null) => void;
  onAttachmentRemove: (id: string) => void;
  onSend: () => void;
  onCancel: () => void;
  /** 输入区生命周期事实；由持有会话状态的调用方映射，本面板只补草稿/附件有无。 */
  composerPhase: ComposerPhase;
  /** 本轮模型调用正在指数退避重试；同一条消息内原地更新。 */
  retry?: ConversationRetry;
  /** Agent worker 链路状态；与模型重试/错误互斥展示。 */
  connection?: AgentConnectionState;
  /** 上下文摘要压缩生命周期；独立于模型 run 状态。 */
  contextCompaction?: ContextCompactionStatus;
  /** 已成功摘要的边界；按 throughMessageId 插入消息流。 */
  compactionBoundaries?: readonly ContextCompactionBoundary[];
  /** 本轮思考耗时（毫秒），回答开始输出后冻结。 */
  thinkingMs?: number;
  /**
   * 模型调用失败的提示，直接显示在对话正文末尾（未登录时是统一的登录提示）。
   * 发送失败属于本轮对话的结果，不再另弹浮层横条。
   */
  error?: string;
  /**
   * 传了才在提示里出现「去登录」按钮：仅在 `error` 确定是「需要登录」时传入。
   * 登录动作由调用方执行，面板本身不认识账号体系。
   */
  onSignIn?: () => void;
  /**
   * 本地模型可用时传入：失败提示里给出「配置本地模型」替代路径。
   * 与 `onSignIn` 并列，两者都由调用方按失败原因和包能力决定。
   */
  onConfigureModel?: () => void;
  /** 分叉对话：从当前消息开启新对话。 */
  onFork?: () => void;
  /** 朗读一条 assistant 消息（messageId 用于宿主去重与取消）。缺省时操作条不出现「朗读」。 */
  onAloud?: (messageId: string, text: string) => void;
  /** 消息流与输入框之间的窄提示（如语音合成失败）；不属于本轮模型失败。 */
  notice?: ReactNode;
  /** 点赞/点踩反馈。 */
  onVote?: (vote: "up" | "down" | null) => void;
  /** 清空对话历史（经网关链路归零，所有订阅方同步）；缺省不显示清空入口。 */
  onClear?: () => void;
  /** 清空不可用的原因（活动回复进行中/没有消息）；设置即禁用按钮并以 title 提示。 */
  clearDisabledReason?: string;
  sessions?: readonly ConversationSessionSummary[];
  activeConversationId?: string;
  historyError?: string;
  historyHasMore?: boolean;
  historyLoading?: boolean;
  /** 打开历史列表时刷新一次；列表本身由调用方的会话 owner 持有。 */
  onHistoryOpen?: () => void;
  onLoadMoreHistory?: () => void;
  onNewConversation?: () => void;
  onResumeConversation?: (conversationId: string) => void;
  onDeleteConversation?: (conversationId: string) => Promise<void>;
  onClose: () => void;
  bridge?: DesktopBridge;
  stealth: boolean;
}

/** AI 对话面板：消息流 + 截图附件 + 输入区。 */
export function ChatPanel({
  messages,
  pendingPrompts = [],
  draft,
  attachments,
  fileInputRef,
  title = "AI 对话",
  variant = "chat",
  inputLabel = "补充问题",
  placeholder,
  showComposer = true,
  voiceComposer,
  emptyState,
  showAttachments = true,
  headerAction,
  onDraftChange,
  onAttachmentChange,
  onAttachmentRemove,
  onSend,
  onCancel,
  composerPhase,
  retry,
  connection,
  contextCompaction,
  compactionBoundaries,
  thinkingMs,
  error,
  onSignIn,
  onConfigureModel,
  onFork,
  onAloud,
  notice,
  onVote,
  onClear,
  clearDisabledReason,
  sessions,
  activeConversationId,
  historyError,
  historyHasMore = false,
  historyLoading = false,
  onHistoryOpen,
  onLoadMoreHistory,
  onNewConversation,
  onResumeConversation,
  onDeleteConversation,
  onClose,
  bridge: _bridge,
  stealth: _stealth,
}: ChatPanelProps) {
  const composerInputRef = useRef<HTMLTextAreaElement>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const composerState = withComposerContent(
    composerPhase,
    draft.trim().length > 0 || attachments.length > 0,
  );
  const connectionNotice = formatConnectionNotice(connection);
  const timeline = mergeCompactionBoundaries(messages, compactionBoundaries);
  // 失败原因已归位到具体消息时，底部不再重复同一条会话级提示。
  const messageHasError = messages.some((message) => message.errorText !== undefined);

  // 内容指纹：消息增减/正文与思维链流式增长都会变化，驱动 MessageStream 自动跟随；
  // 失败提示也算本轮结果，出现时要能滚到可见位置。
  const contentKey = [
    ...messages.map(
      (message) =>
        `${message.id}:${message.text.length}:${message.reasoning?.length ?? 0}:${partsContentKey(message.parts)}:${message.errorText?.length ?? 0}`,
    ),
    ...pendingPrompts.map((prompt) => `pending:${prompt.id}:${prompt.text.length}`),
    retry ? `retry:${retry.attempt}/${retry.maxRetries}` : "",
    error ? `error:${error}` : "",
    connection ? `connection:${connection.revision}` : "",
    contextCompaction ? `compaction:${contextCompaction.state}:${contextCompaction.updatedAt}` : "",
    ...(compactionBoundaries ?? []).map(
      (boundary) =>
        `boundary:${boundary.id}:${boundary.summary.length}:${boundary.instructions?.length ?? 0}`,
    ),
  ].join("|");
  const headerActions =
    headerAction || onClear || sessions !== undefined || onNewConversation ? (
      <div className="panel-header-action chat-panel-header-actions">
        {headerAction}
        {sessions !== undefined && (
          <SurfaceButton
            aria-label={historyOpen ? "返回对话" : "查看会话历史"}
            onClick={() => {
              if (!historyOpen) onHistoryOpen?.();
              setHistoryOpen((open) => !open);
            }}
            variant="quiet"
          >
            {historyOpen ? "返回" : "历史"}
          </SurfaceButton>
        )}
        {onNewConversation && (
          <SurfaceButton
            aria-label="新建对话"
            onClick={() => {
              setHistoryOpen(false);
              onNewConversation();
            }}
            variant="quiet"
          >
            新对话
          </SurfaceButton>
        )}
        {onClear && (
          <SurfaceButton
            aria-label={clearDisabledReason ?? "清空对话历史"}
            disabled={Boolean(clearDisabledReason)}
            onClick={onClear}
            variant="quiet"
          >
            清空
          </SurfaceButton>
        )}
      </div>
    ) : undefined;
  return (
    <PanelShell
      context={attachments.length ? "截图已添加，可补充问题" : undefined}
      headerAction={headerActions}
      onClose={onClose}
      title={title}
      variant={variant}
    >
      {historyOpen ? (
        <ChatHistoryPanel
          activeConversationId={activeConversationId ?? ""}
          error={historyError}
          hasMore={historyHasMore}
          loading={historyLoading}
          onDelete={onDeleteConversation ?? (async () => {})}
          onLoadMore={onLoadMoreHistory}
          onResume={(conversationId) => {
            setHistoryOpen(false);
            onResumeConversation?.(conversationId);
          }}
          sessions={sessions ?? []}
        />
      ) : (
        <>
          <MessageStream
            ariaLabel="对话消息"
            contentKey={contentKey}
            viewportClassName="conversation conversation--chat"
          >
            {timeline.map((item) => {
              if (item.kind === "compaction") {
                return <CompactionBoundaryCard boundary={item.boundary} key={item.id} />;
              }
              const message = item.message;
              return (
                <article className={`chat-message chat-message--${message.role}`} key={item.id}>
                  {message.role === "user" ? (
                    <div className="message-content">
                      {message.images?.map((image, index) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: 持久化消息只带图片内容，没有稳定 id
                        <figure className="message-attachment" key={`${message.id}-${index}`}>
                          <img alt="用户添加的截图" src={image.dataUrl} />
                        </figure>
                      ))}
                      {message.text}
                    </div>
                  ) : (
                    <>
                      {message.waitingForStream && (
                        <div aria-label="回复运行中" className="conversation-running" role="status">
                          <LoaderCircle
                            aria-hidden="true"
                            className="conversation-running-icon"
                            size={15}
                          />
                        </div>
                      )}
                      <AssistantMessage
                        content={message.text}
                        onAloud={onAloud ? (text) => onAloud(message.id, text) : undefined}
                        onFork={onFork}
                        onReply={() => {
                          composerInputRef.current?.focus();
                        }}
                        onVote={onVote}
                        parts={message.parts}
                        reasoning={message.reasoning}
                        streaming={
                          message.status === "streaming" && message.id === messages.at(-1)?.id
                        }
                        thinking={message.thinking === true}
                        thinkingMs={thinkingMs}
                      />
                      {message.errorText === undefined ? null : (
                        <ModelErrorNotice
                          message={message.errorText}
                          onConfigureModel={onConfigureModel}
                          onSignIn={onSignIn}
                        />
                      )}
                    </>
                  )}
                </article>
              );
            })}
            {pendingPrompts.map((prompt) => (
              <article className="chat-message chat-message--user" key={prompt.id}>
                <div className="message-content">
                  {prompt.images.map((image, index) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: 本地待发送图片没有稳定 id
                    <figure className="message-attachment" key={`${prompt.id}-${index}`}>
                      <img alt="用户添加的截图" src={image.dataUrl} />
                    </figure>
                  ))}
                  {prompt.text}
                </div>
              </article>
            ))}
            {timeline.length === 0 && pendingPrompts.length === 0 ? emptyState : null}
            {contextCompaction && <ContextCompactionNotice status={contextCompaction} />}
            <ConnectionNotice state={connection} />
            {!connectionNotice && retry && <RetryNotice retry={retry} />}
            {!connectionNotice && !messageHasError && error && (
              <ModelErrorNotice
                message={error}
                onSignIn={onSignIn}
                onConfigureModel={onConfigureModel}
              />
            )}
          </MessageStream>
          {notice}
          {showComposer ? (
            <ConversationComposer
              inputLabel={inputLabel}
              inputRef={composerInputRef}
              onAddAttachment={showAttachments ? () => fileInputRef.current?.click() : undefined}
              onPasteImages={(files) => {
                if (showAttachments && files[0]) onAttachmentChange(files[0]);
              }}
              onStop={onCancel}
              onSubmit={onSend}
              onValueChange={onDraftChange}
              placeholder={placeholder ?? (attachments.length ? "补充说明…" : "输入消息…")}
              showAttachmentButton={showAttachments}
              state={composerState}
              value={draft}
            >
              {showAttachments ? (
                <input
                  accept="image/*"
                  aria-label="选择截图图片"
                  className="file-input-hidden"
                  onChange={(event) => {
                    onAttachmentChange(event.target.files?.[0] ?? null);
                    event.target.value = "";
                  }}
                  ref={fileInputRef}
                  type="file"
                />
              ) : null}
              {attachments.map((att) => (
                <div className="attachment-preview" key={att.id}>
                  <img alt="待发送截图预览" src={att.previewUrl} />
                  <span>{att.name}</span>
                  <button
                    aria-label="移除截图"
                    onClick={() => onAttachmentRemove(att.id)}
                    type="button"
                  >
                    <X aria-hidden="true" size={ICON_SM} />
                  </button>
                </div>
              ))}
            </ConversationComposer>
          ) : voiceComposer ? (
            voiceComposer
          ) : null}
        </>
      )}
    </PanelShell>
  );
}
