/** `/sessions` 行模型：把 live presence 与持久化摘要合并成一张列表；纯函数。 */
import type { ConversationSessionSummary } from "@answra/shared";
import type { TurnOutcome } from "@answra/shared/schema";
import {
  presenceTitle,
  type TuiSessionPresence,
  type TuiSessionRunStatus,
} from "../../app/sessionPresence";

/** 时间/状态列宽度；面板按它对齐标题列。 */
export const SESSION_STAMP_LENGTH = 16;
/** 标题至少保留的列数；不足时不展示 activity 段。 */
export const SESSION_TITLE_MIN_COLUMNS = 16;
/** activity 段最多占用的列数，避免长工具名挤掉标题。 */
export const SESSION_ACTIVITY_MAX_COLUMNS = 20;
/** activity 段的最小可用列数；再窄就整段让位给标题。 */
export const SESSION_ACTIVITY_MIN_COLUMNS = 8;

export interface SessionListRow {
  readonly conversationId: string;
  readonly title: string;
  /** 本进程内已注册；false 表示只有持久化摘要。 */
  readonly live: boolean;
  readonly status: TuiSessionRunStatus;
  readonly queued: number;
  readonly attention: boolean;
  readonly outcome?: TurnOutcome;
  readonly updatedAt?: string;
  /** 运行中的当前动作；只有 live 会话可能携带。 */
  readonly activity?: string;
  /** 本轮运行的本地开始时间；只有 live 会话可能携带。 */
  readonly startedAt?: number;
}

/**
 * live 在前、历史在后，按 `conversationId` 去重。
 *
 * live 行以运行事实为准；同一会话已有摘要时只补 `updatedAt`，不覆盖标题与状态。
 */
export function sessionListRows(
  live: readonly TuiSessionPresence[],
  history: readonly ConversationSessionSummary[],
): readonly SessionListRow[] {
  const summaries = new Map(history.map((item) => [item.conversationId, item]));
  const seen = new Set<string>();
  const rows: SessionListRow[] = [];
  for (const session of live) {
    seen.add(session.conversationId);
    const summary = summaries.get(session.conversationId);
    rows.push({
      conversationId: session.conversationId,
      title: presenceTitle(session),
      live: true,
      status: session.status,
      queued: session.queued,
      attention: session.attention,
      ...(session.outcome === undefined ? {} : { outcome: session.outcome }),
      ...(summary === undefined ? {} : { updatedAt: summary.updatedAt }),
      ...(session.activity === undefined ? {} : { activity: session.activity }),
      ...(session.startedAt === undefined ? {} : { startedAt: session.startedAt }),
    });
  }
  for (const item of history) {
    if (seen.has(item.conversationId)) continue;
    seen.add(item.conversationId);
    rows.push({
      conversationId: item.conversationId,
      title: item.title,
      live: false,
      status: "idle",
      queued: 0,
      attention: false,
      updatedAt: item.updatedAt,
    });
  }
  return rows;
}

export type SessionRowTone = "running" | "muted" | "success" | "error";

export interface SessionRowMark {
  readonly glyph: string;
  readonly tone: SessionRowTone;
}

/** 状态列：运行/取消优先，其次未查看的终态，再次 live 空闲；纯历史留空。 */
export function sessionRowMark(row: SessionListRow): SessionRowMark {
  if (row.status === "running") return { glyph: "●", tone: "running" };
  if (row.status === "cancelling") return { glyph: "◌", tone: "muted" };
  if (row.attention && row.outcome === "failed") return { glyph: "!", tone: "error" };
  if (row.attention && row.outcome === "completed") return { glyph: "✓", tone: "success" };
  return { glyph: row.live ? "·" : " ", tone: "muted" };
}

/**
 * 时间列：运行中的 live 会话显示本轮耗时；其余优先摘要更新时间，无摘要时用运行状态占位。
 *
 * `now` 由调用方传入，保证纯函数可测，也避免每次渲染隐式读时钟。
 */
export function sessionRowStamp(row: SessionListRow, now: number): string {
  if (row.live && row.status === "running" && row.startedAt !== undefined) {
    const elapsed = formatSessionElapsed(now - row.startedAt);
    return (row.queued > 0 ? `${elapsed} +${row.queued}` : elapsed).padEnd(SESSION_STAMP_LENGTH);
  }
  if (row.updatedAt !== undefined) {
    return row.updatedAt
      .slice(0, SESSION_STAMP_LENGTH)
      .replace("T", " ")
      .padEnd(SESSION_STAMP_LENGTH);
  }
  const text =
    row.status === "cancelling"
      ? "cancelling"
      : row.status === "running"
        ? row.queued > 0
          ? `running +${row.queued}`
          : "running"
        : row.queued > 0
          ? `queued ${row.queued}`
          : "idle";
  return text.padEnd(SESSION_STAMP_LENGTH);
}

/** activity 段可用的列数；标题不足 `SESSION_TITLE_MIN_COLUMNS` 时整段让位。 */
export function sessionActivityColumns(titleColumns: number): number {
  const available = Math.min(
    SESSION_ACTIVITY_MAX_COLUMNS,
    titleColumns - SESSION_TITLE_MIN_COLUMNS,
  );
  return available < SESSION_ACTIVITY_MIN_COLUMNS ? 0 : available;
}

/** 耗时文案：秒级到小时级，固定宽度内尽量短且不丢量级。 */
export function formatSessionElapsed(durationMs: number): string {
  const seconds = Math.max(0, Math.floor(durationMs / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    const rest = seconds % 60;
    return rest === 0 ? `${minutes}m` : `${minutes}m${String(rest).padStart(2, "0")}s`;
  }
  const hours = Math.floor(minutes / 60);
  return `${hours}h${String(minutes % 60).padStart(2, "0")}m`;
}
