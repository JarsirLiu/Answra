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

/** 时间列：有摘要用更新时间；live 且无摘要时用运行状态占位，保持固定宽度。 */
export function sessionRowStamp(row: SessionListRow): string {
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
