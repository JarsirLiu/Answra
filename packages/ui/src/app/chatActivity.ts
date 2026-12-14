/**
 * 聊天域的活动投影：只认识会话视图，产出中立事实层的 `ConversationActivity`。
 *
 * 桌宠不再逐个字段关心 `activeTurnId` / `queued` / 工具状态；字段到状态的折叠
 * 只发生在这里，其他领域（答题复用它，面试发布自己的语音事实）不复制这套规则。
 */
import type { ConversationViewMessage } from "../components/chat/conversationMessage";
import type { ConversationActivity } from "../session/activityFacts";

const ACTIVE_TOOL_STATES = new Set(["input-streaming", "pending", "awaiting-approval", "running"]);
const STREAMING_PART_STATES = new Set(["started", "streaming"]);

/** 会话句柄里投影活动需要的字段子集。 */
export interface ConversationActivitySource {
  activeTurnId?: string | undefined;
  activeMessageId?: string | undefined;
  sendPending: boolean;
  /** 宿主以 `status: "queued"` 确认消息已进入队列、Turn 尚未开始。 */
  queued?: boolean | undefined;
  replyError?: string | undefined;
  messages: readonly ConversationViewMessage[];
}

/** 把一次会话的活动句柄折叠成粗粒度状态；是纯函数，便于单测与复用。 */
export function activityFromConversation(source: ConversationActivitySource): ConversationActivity {
  const active = source.activeMessageId
    ? source.messages.find((message) => message.id === source.activeMessageId)
    : undefined;
  const parts = active?.parts ?? [];
  const working = parts.some((part) => part.kind === "tool" && ACTIVE_TOOL_STATES.has(part.state));
  const streamingText =
    parts.some((part) => part.kind === "text" && STREAMING_PART_STATES.has(part.state)) ||
    (active?.status === "streaming" && !working && active.text.length > 0);
  const pending = Boolean(
    source.activeTurnId || source.activeMessageId || source.sendPending || source.queued,
  );
  // 「排队中」只认宿主确认过的队列事实。`sendPending` 是发送调用的在途标记，
  // 它不会因为任何一方没兑现而自愈；拿它推导队列状态，一旦某个等待悬挂，
  // 桌宠就会在回复早已结束后一直显示「排队中」。
  const waiting = source.queued === true;
  const replying = pending && !working && streamingText;
  const thinking = pending && !working && !replying && !waiting;
  return {
    pending,
    thinking,
    working,
    replying,
    waiting,
    ...(source.replyError ? { error: source.replyError } : {}),
  };
}
