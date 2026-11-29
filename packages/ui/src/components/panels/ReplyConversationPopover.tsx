import type { AgentConnectionState, DesktopBridge, ReplyBarActivity } from "@answra/shared";
import { isAuthRequiredError } from "@answra/shared";
import { AlertCircle, FileText, Wrench } from "lucide-react";
import type { ReplyConversationMessage } from "../../app/useReplyConversation";
import { ICON_SM } from "../../tokens";
import {
  AssistantMessage,
  ConnectionNotice,
  formatConnectionNotice,
  MessageStream,
  ModelErrorNotice,
  RetryNotice,
} from "../chat";
import type { ConversationRetry } from "../chat/conversationMessage";
import "./ReplyConversationPopover.css";

interface ReplyConversationPopoverProps {
  messages: ReplyConversationMessage[];
  activeMessageId?: string;
  retry?: ConversationRetry;
  error?: string;
  /** Agent worker 链路状态；与模型重试/错误互斥展示。 */
  connection?: AgentConnectionState;
  placement: "above" | "below";
  stealth: boolean;
  bridge?: DesktopBridge;
  /** 本地模型可用时传入：失败提示里给出「配置本地模型」替代路径。 */
  onConfigureModel?: () => void;
}

/**
 * 回复条展开的对话页：由 chat/ 组合部件拼装——
 * MessageStream（自动跟随 + 定位按钮）+ AssistantMessage（思考/正文/操作条），
 * 工具/来源/错误等自定义活动卡片走 children 插槽。
 */
export function ReplyConversationPopover({
  messages,
  activeMessageId,
  retry,
  error,
  connection,
  placement,
  stealth: _stealth,
  bridge,
  onConfigureModel,
}: ReplyConversationPopoverProps) {
  const signIn = () => {
    void bridge?.loginAccount?.();
  };
  // 同一表面只留一处失败：本轮已有流式 error 活动项时，本节不再重复提示。
  const hasErrorActivity = messages.some((message) =>
    message.activities.some((activity) => activity.kind === "error"),
  );
  // 失败原因已归位到具体消息时，本节不再重复会话级尾注。
  const hasMessageError = messages.some((message) => message.errorText !== undefined);
  const failure = error;
  const connectionNotice = formatConnectionNotice(connection);
  const failureNeedsSignIn = isAuthRequiredError(failure ?? "");
  const visibleMessages = messages.filter(
    (message) =>
      !(
        message.role === "assistant" &&
        message.status === "interrupted" &&
        !textContent(message) &&
        !reasoningText(message) &&
        message.activities.length === 0
      ),
  );
  const contentKey = [
    ...messages.map(
      (message) =>
        `${message.id}:${message.text.length}:${message.status}:${message.errorText?.length ?? 0}:${message.activities
          .map((item) => `${item.kind}:${item.text.length}`)
          .join(",")}`,
    ),
    retry ? `retry:${retry.attempt}/${retry.maxRetries}` : "",
    connection ? `connection:${connection.revision}` : "",
  ].join("|");

  return (
    <section
      aria-label="当前对话"
      className="reply-conversation-popover floating-surface"
      data-placement={placement}
    >
      <header className="reply-conversation-header">
        <h2>当前对话</h2>
        {activeMessageId && <span className="reply-conversation-live">实时输出</span>}
      </header>
      <MessageStream
        ariaLabel="当前对话"
        contentKey={contentKey}
        viewportClassName="reply-conversation-scroll"
      >
        {visibleMessages.map((message) => (
          <article
            className={`reply-conversation-message reply-conversation-message--${message.role}`}
            key={message.id}
          >
            {message.role === "user" ? (
              <div className="reply-conversation-user-content">
                {(message.images ?? []).map((image) => (
                  <figure className="reply-conversation-image" key={`${message.id}-${image.name}`}>
                    <img alt="题目截图" src={image.dataUrl} />
                  </figure>
                ))}
                {message.text && <p>{message.text}</p>}
              </div>
            ) : (
              <AssistantMessage
                caret={isActive(message, activeMessageId) && hasStreamingText(message)}
                content={textContent(message)}
                reasoning={reasoningText(message)}
                streaming={isActive(message, activeMessageId)}
                thinking={message.thinking === true}
              >
                {message.activities
                  .filter((activity) => activity.kind !== "thinking" && activity.kind !== "text")
                  .map((activity) => (
                    <ActivityCard activity={activity} key={`${activity.kind}:${activity.id}`} />
                  ))}
                {message.errorText === undefined ? null : (
                  <ModelErrorNotice
                    message={message.errorText}
                    onConfigureModel={
                      isAuthRequiredError(message.errorText) ? onConfigureModel : undefined
                    }
                    onSignIn={isAuthRequiredError(message.errorText) ? signIn : undefined}
                  />
                )}
              </AssistantMessage>
            )}
          </article>
        ))}
        <ConnectionNotice state={connection} />
        {!connectionNotice && retry && <RetryNotice retry={retry} />}
        {!connectionNotice && failure && !hasErrorActivity && !hasMessageError && (
          <ModelErrorNotice
            message={failure}
            onSignIn={failureNeedsSignIn ? signIn : undefined}
            onConfigureModel={failureNeedsSignIn ? onConfigureModel : undefined}
          />
        )}
        {visibleMessages.length === 0 && !failure && !connectionNotice && (
          <p className="reply-conversation-empty">发送后将在这里显示本轮对话</p>
        )}
      </MessageStream>
    </section>
  );
}

function isActive(message: ReplyConversationMessage, activeMessageId: string | undefined): boolean {
  return message.id === activeMessageId && message.status === "streaming";
}

function reasoningText(message: ReplyConversationMessage): string {
  return message.activities
    .filter((activity) => activity.kind === "thinking")
    .map((activity) => activity.text)
    .filter(Boolean)
    .join("\n\n");
}

function textContent(message: ReplyConversationMessage): string {
  const parts = message.activities
    .filter((activity) => activity.kind === "text")
    .map((activity) => activity.text)
    .filter(Boolean);
  return parts.length ? parts.join("\n\n") : message.text;
}

function hasStreamingText(message: ReplyConversationMessage): boolean {
  const last = message.activities[message.activities.length - 1];
  return last?.kind === "text";
}

function ActivityCard({ activity }: { activity: ReplyBarActivity }) {
  if (activity.kind === "status" && !activity.text) return null;
  const Icon =
    activity.kind === "tool" ? Wrench : activity.kind === "source" ? FileText : AlertCircle;
  return (
    <div className={`reply-conversation-activity reply-conversation-activity--${activity.kind}`}>
      <Icon aria-hidden="true" size={ICON_SM} />
      <div className="reply-conversation-activity-body">
        <strong>{activity.label}</strong>
        {activity.text && <p>{activity.text}</p>}
      </div>
    </div>
  );
}
