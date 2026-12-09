import type { ConversationSessionSummary } from "@answra/shared";
import { describe, expect, it } from "vitest";
import type { TuiSessionPresence } from "../../../src/tui/app/sessionPresence";
import {
  SESSION_STAMP_LENGTH,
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
  it("formats the summary timestamp to a fixed width", () => {
    const [row] = sessionListRows([], [summary("history", "历史")]);
    const stamp = row === undefined ? "" : sessionRowStamp(row);
    expect(stamp).toBe("2026-11-17 09:28".padEnd(SESSION_STAMP_LENGTH));
    expect(stamp).toHaveLength(SESSION_STAMP_LENGTH);
  });

  it("describes live state when there is no summary", () => {
    const [running, queued] = sessionListRows(
      [presence("running", { status: "running", queued: 2 }), presence("queued", { queued: 1 })],
      [],
    );
    expect(running === undefined ? "" : sessionRowStamp(running)).toBe(
      "running +2".padEnd(SESSION_STAMP_LENGTH),
    );
    expect(queued === undefined ? "" : sessionRowStamp(queued)).toBe(
      "queued 1".padEnd(SESSION_STAMP_LENGTH),
    );
  });
});
