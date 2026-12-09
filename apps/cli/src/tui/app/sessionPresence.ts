/**
 * 多会话 presence 投影：标题派生、帧事实与后台计数；纯函数，不持有 store 或 host。
 *
 * 运行事实归 `TuiRunController`，Turn 终态只取 durable `turn-end`；
 * 本模块只负责把二者翻译成展示词汇，不产生第二份运行状态。
 */
import {
  type ConversationMessage,
  type SessionFrame,
  type TurnOutcome,
  turnOutcomeOfItemStatus,
} from "@answra/shared/schema";

/** 每会话运行阶段；活动会话沿用它作为 `TuiRunPhase`。 */
export type TuiSessionRunStatus = "idle" | "running" | "cancelling";

/** 与 Agent 持久化摘要一致的标题长度：超长截断后加省略号。 */
export const SESSION_TITLE_MAX_CHARS = 80;

export function sessionTitleOfText(text: string): string | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  const chars = Array.from(trimmed);
  return chars.length > SESSION_TITLE_MAX_CHARS
    ? `${chars.slice(0, SESSION_TITLE_MAX_CHARS).join("")}…`
    : trimmed;
}

/** 标题只做展示派生：取首个非空 user 文本，不写回历史摘要。 */
export function sessionTitleOfMessages(
  messages: readonly ConversationMessage[],
): string | undefined {
  const text = messages.find((message) => message.role === "user")?.text;
  return text === undefined ? undefined : sessionTitleOfText(text);
}

/** 控制器发布的每会话运行事实；不含标题、终态与 attention。 */
export interface TuiSessionRuntimeFact {
  readonly conversationId: string;
  readonly status: TuiSessionRunStatus;
  /** 已交给 host、尚未开始的 turn 数。 */
  readonly queued: number;
}

/** 展示投影；活动会话同样在内，由 UI 决定是否展示。 */
export interface TuiSessionPresence extends TuiSessionRuntimeFact {
  readonly title?: string;
  /** 最近一次 durable `turn-end` 的终态；没有收口帧时缺省。 */
  readonly outcome?: TurnOutcome;
  /** 非活动会话有未查看的完成/失败时置位；切回会话清除。 */
  readonly attention: boolean;
}

/**
 * durable 帧对 presence 的意义。
 *
 * `turn-progress` 覆盖异常收口后提升的 Turn：本地队列已空，但 agent 侧仍有 Turn。
 */
export type TuiPresenceFrame =
  | {
      readonly kind: "user";
      readonly conversationId: string;
      readonly seq: number;
      readonly title?: string;
      readonly turnId?: string;
    }
  | {
      readonly kind: "turn-end";
      readonly conversationId: string;
      readonly seq: number;
      readonly turnId?: string;
      readonly outcome: TurnOutcome;
      readonly errorText?: string;
    }
  | {
      readonly kind: "turn-progress";
      readonly conversationId: string;
      readonly seq: number;
      readonly turnId: string;
    }
  | { readonly kind: "other"; readonly conversationId: string; readonly seq: number };

export function presenceFrameOf(frame: SessionFrame): TuiPresenceFrame {
  const { item } = frame.event;
  const base = { conversationId: frame.sessionId, seq: frame.seq };
  switch (item.payload.kind) {
    case "user": {
      const title = sessionTitleOfText(item.payload.text);
      return {
        ...base,
        kind: "user",
        ...(title === undefined ? {} : { title }),
        ...(item.turnId === undefined ? {} : { turnId: item.turnId }),
      };
    }
    case "turn-end": {
      const errorText = item.payload.errorText?.trim();
      return {
        ...base,
        kind: "turn-end",
        ...(item.turnId === undefined ? {} : { turnId: item.turnId }),
        outcome: turnOutcomeOfItemStatus(item.status),
        ...(errorText === undefined || errorText === "" ? {} : { errorText }),
      };
    }
    case "text":
    case "reasoning":
    case "tool-call":
    case "tool-result":
      return item.turnId === undefined
        ? { ...base, kind: "other" }
        : { ...base, kind: "turn-progress", turnId: item.turnId };
    default:
      return { ...base, kind: "other" };
  }
}

/** 展示标题：没有 user 文本时退化为会话 id 前缀，不写回任何持久化摘要。 */
export function presenceTitle(session: {
  readonly conversationId: string;
  readonly title?: string;
}): string {
  return session.title ?? session.conversationId.slice(0, 8);
}

export interface TuiBackgroundCounts {
  readonly running: number;
  readonly queued: number;
  readonly failed: number;
  readonly done: number;
}

/**
 * 后台计数只统计非活动会话。
 *
 * `running` / `queued` 是仍在进行的量；`failed` / `done` 是尚未查看的完成数，
 * 由 attention 表达，查看或重新提交后不再计入。
 */
export function backgroundCounts(
  sessions: readonly TuiSessionPresence[],
  activeConversationId: string | undefined,
): TuiBackgroundCounts {
  let running = 0;
  let queued = 0;
  let failed = 0;
  let done = 0;
  for (const session of sessions) {
    if (session.conversationId === activeConversationId) continue;
    if (session.status !== "idle") running += 1;
    queued += session.queued;
    if (!session.attention || session.status !== "idle") continue;
    if (session.outcome === "failed") failed += 1;
    if (session.outcome === "completed") done += 1;
  }
  return { running, queued, failed, done };
}

export function samePresence(
  left: readonly TuiSessionPresence[],
  right: readonly TuiSessionPresence[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((session, index) => {
    const other = right[index];
    return (
      other !== undefined &&
      session.conversationId === other.conversationId &&
      session.status === other.status &&
      session.queued === other.queued &&
      session.title === other.title &&
      session.outcome === other.outcome &&
      session.attention === other.attention
    );
  });
}
