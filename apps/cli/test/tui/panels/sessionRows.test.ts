import type { ConversationSessionSummary } from "@answra/shared";
import { describe, expect, it } from "vitest";
import type { TuiSessionPresence } from "../../../src/tui/app/sessionPresence";
import {
  formatSessionElapsed,
  SESSION_ACTIVITY_MAX_COLUMNS,
  SESSION_STAMP_LENGTH,
  sessionActivityColumns,
  sessionListRows,
  sessionRowMark,
  sessionRowStamp,
} from "../../../src/tui/panels/sessions/sessionRows";

function presence(
  conversationId: string,
  overrides: Partial<TuiSessionPresence> = {},
): TuiSessionPresence {
  return {
    conversationId,
    status: "idle",
    queued: 0,
    attention: false,
    ...overrides,
  };
}

function summary(conversationId: string, title: string): ConversationSessionSummary {
  return {
    conversationId,
    scope: "coding",
    title,
    messageCount: 2,
    createdAt: "2026-11-17T09:00:00.000Z",
    updatedAt: "2026-11-17T09:28:00.000Z",
  };
}

describe("sessionListRows", () => {
  it("puts live sessions first and keeps history order behind them", () => {
    const rows = sessionListRows(
      [presence("live-1", { title: "活的" })],
      [summary("history-1", "历史一"), summary("history-2", "历史二")],
    );

    expect(rows.map((row) => row.conversationId)).toEqual(["live-1", "history-1", "history-2"]);
    expect(rows[0]).toMatchObject({ title: "活的", live: true, status: "idle" });
    expect(rows[1]).toMatchObject({ title: "历史一", live: false, status: "idle" });
  });

  it("dedupes by conversation id and keeps the live title", () => {
    const rows = sessionListRows(
      [presence("conversation-1", { title: "实时标题", status: "running" })],
      [summary("conversation-1", "旧标题"), summary("conversation-2", "其它")],
    );

    expect(rows.map((row) => row.conversationId)).toEqual(["conversation-1", "conversation-2"]);
    expect(rows[0]).toMatchObject({
      title: "实时标题",
      live: true,
      status: "running",
      updatedAt: "2026-11-17T09:28:00.000Z",
    });
  });

  it("falls back to the conversation id prefix for a live session without a title", () => {
    const rows = sessionListRows([presence("abcdef1234567890")], []);
    expect(rows[0]?.title).toBe("abcdef12");
  });

  it("carries the activity and start time of a live session", () => {
    const [row] = sessionListRows(
      [
        presence("live", {
          status: "running",
          activity: "运行 Grep",
          startedAt: 1_700_000_000_000,
        }),
      ],
      [],
    );
    expect(row).toMatchObject({ activity: "运行 Grep", startedAt: 1_700_000_000_000 });
  });

  it("keeps history rows free of run state", () => {
    const [row] = sessionListRows([], [summary("history", "历史")]);
    expect(row?.activity).toBeUndefined();
    expect(row?.startedAt).toBeUndefined();
  });
});

describe("sessionRowMark", () => {
  it("prefers run state over attention", () => {
    const [row] = sessionListRows(
      [presence("a", { status: "running", attention: true, outcome: "failed" })],
      [],
    );
    expect(row === undefined ? undefined : sessionRowMark(row)).toEqual({
      glyph: "●",
      tone: "running",
    });
  });

  it("shows unseen outcomes for idle live sessions", () => {
    const [failed, completed] = sessionListRows(
      [
        presence("failed", { outcome: "failed", attention: true }),
        presence("done", { outcome: "completed", attention: true }),
      ],
      [],
    );
    expect(failed === undefined ? undefined : sessionRowMark(failed)).toEqual({
      glyph: "!",
      tone: "error",
    });
    expect(completed === undefined ? undefined : sessionRowMark(completed)).toEqual({
      glyph: "✓",
      tone: "success",
    });
  });

  it("marks idle live sessions and leaves history blank", () => {
    const [live, history] = [
      ...sessionListRows([presence("live")], []),
      ...sessionListRows([], [summary("history", "历史")]),
    ];
    expect(live === undefined ? undefined : sessionRowMark(live)).toEqual({
      glyph: "·",
      tone: "muted",
    });
    expect(history === undefined ? undefined : sessionRowMark(history)).toEqual({
      glyph: " ",
      tone: "muted",
    });
  });
});

describe("sessionRowStamp", () => {
  const NOW = Date.parse("2026-11-17T09:30:00.000Z");

  it("formats the summary timestamp to a fixed width", () => {
    const [row] = sessionListRows([], [summary("history", "历史")]);
    const stamp = row === undefined ? "" : sessionRowStamp(row, NOW);
    expect(stamp).toBe("2026-11-17 09:28".padEnd(SESSION_STAMP_LENGTH));
    expect(stamp).toHaveLength(SESSION_STAMP_LENGTH);
  });

  it("describes live state when there is no summary", () => {
    const [running, queued] = sessionListRows(
      [presence("running", { status: "running", queued: 2 }), presence("queued", { queued: 1 })],
      [],
    );
    expect(running === undefined ? "" : sessionRowStamp(running, NOW)).toBe(
      "running +2".padEnd(SESSION_STAMP_LENGTH),
    );
    expect(queued === undefined ? "" : sessionRowStamp(queued, NOW)).toBe(
      "queued 1".padEnd(SESSION_STAMP_LENGTH),
    );
  });

  it("prefers elapsed time over the stale summary stamp while running", () => {
    const [row] = sessionListRows(
      [
        presence("live", {
          status: "running",
          queued: 1,
          startedAt: NOW - 80_000,
        }),
      ],
      [summary("live", "运行中")],
    );
    expect(row === undefined ? "" : sessionRowStamp(row, NOW)).toBe(
      "1m20s +1".padEnd(SESSION_STAMP_LENGTH),
    );
  });

  it("keeps the summary stamp when the session is idle again", () => {
    const [row] = sessionListRows(
      [presence("live", { startedAt: NOW - 80_000 })],
      [summary("live", "空闲")],
    );
    expect(row === undefined ? "" : sessionRowStamp(row, NOW)).toBe(
      "2026-11-17 09:28".padEnd(SESSION_STAMP_LENGTH),
    );
  });
});

describe("formatSessionElapsed", () => {
  it("keeps seconds, adds padded seconds to minutes and hours", () => {
    expect(formatSessionElapsed(0)).toBe("0s");
    expect(formatSessionElapsed(59_999)).toBe("59s");
    expect(formatSessionElapsed(60_000)).toBe("1m");
    expect(formatSessionElapsed(65_000)).toBe("1m05s");
    expect(formatSessionElapsed(3_600_000)).toBe("1h00m");
    expect(formatSessionElapsed(3_930_000)).toBe("1h05m");
  });

  it("never shows negative time when the clock is behind the start", () => {
    expect(formatSessionElapsed(-5_000)).toBe("0s");
  });
});

describe("sessionActivityColumns", () => {
  it("reserves up to the activity cap while the title keeps its minimum", () => {
    expect(sessionActivityColumns(80)).toBe(SESSION_ACTIVITY_MAX_COLUMNS);
    expect(sessionActivityColumns(24)).toBe(8);
  });

  it("gives the whole width to the title when it is too narrow", () => {
    expect(sessionActivityColumns(16)).toBe(0);
    expect(sessionActivityColumns(23)).toBe(0);
  });
});
