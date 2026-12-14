import type { AgentConnectionState, PetState } from "@answra/shared";
import type { ConversationViewMessage } from "../components/chat/conversationMessage";

/**
 * 桌宠状态是既有运行事实的纯投影：不读 store、不订阅频道、不产生第二套状态。
 * 优先级固定为 offline > error > listening > working > thinking > replying > waiting > idle。
 */

const ACTIVE_TOOL_STATES = new Set(["input-streaming", "pending", "awaiting-approval", "running"]);
const STREAMING_PART_STATES = new Set(["started", "streaming"]);

/** `useGeneralChat` / `useScreenshotAnswer` 中桌宠需要的字段子集。 */
export interface ConversationActivitySource {
  activeTurnId?: string | undefined;
  activeMessageId?: string | undefined;
  sendPending: boolean;
  /** 宿主以 `status: "queued"` 确认消息已进入队列、Turn 尚未开始。 */
  queued?: boolean | undefined;
  replyError?: string | undefined;
  messages: readonly ConversationViewMessage[];
}

export interface ConversationActivity {
  pending: boolean;
  thinking: boolean;
  working: boolean;
  replying: boolean;
  waiting: boolean;
  error?: string;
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

/**
 * 聊天与截图答题可能同时存在；截图流程是用户刚发起的即时动作，优先展示它。
 * 没有进行中的流程时保留聊天侧的错误，让失败提示不会被另一个空闲句柄盖掉。
 */
export function pickConversationActivity(
  chat: ConversationActivity | undefined,
  answer: ConversationActivity | undefined,
): ConversationActivity | undefined {
  if (answer && (answer.pending || answer.error)) return answer;
  if (chat?.error) return chat;
  return chat ?? answer;
}

export interface PetDerivationInput {
  connection?: AgentConnectionState | undefined;
  activity?: ConversationActivity | undefined;
  /** 面试麦克风正在采集或启动。 */
  listening?: boolean;
  /** TTS 正在播放；P0 未接入，保留给 P1。 */
  speaking?: boolean;
}

/** 状态派生唯一入口；优先级写在这里，渲染器不自行判断。 */
export function derivePetState(input: PetDerivationInput): PetState {
  if (input.connection && input.connection.status !== "connected") return "offline";
  if (input.activity?.error) return "error";
  if (input.listening) return "listening";
  if (input.activity?.working) return "working";
  if (input.activity?.thinking) return "thinking";
  if (input.activity?.replying) return "replying";
  if (input.activity?.waiting) return "waiting";
  if (input.speaking) return "speaking";
  return "idle";
}

/** 本地静态文案；不与模型输出、工具输入或路径混用。 */
export const PET_STATE_LABELS: Record<PetState, string> = {
  offline: "离线",
  idle: "待机",
  listening: "在听",
  thinking: "思考中",
  working: "处理中",
  replying: "回复中",
  waiting: "排队中",
  done: "完成",
  error: "出错了",
  speaking: "说话中",
};

/** 运行中的状态集合：进入终态时插入一次短暂的 done。 */
export const PET_ACTIVE_STATES: ReadonlySet<PetState> = new Set<PetState>([
  "listening",
  "thinking",
  "working",
  "replying",
  "waiting",
  "speaking",
]);
