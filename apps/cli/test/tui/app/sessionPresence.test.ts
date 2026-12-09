import type { SessionItem } from "@answra/shared/schema";
import { describe, expect, it } from "vitest";
import {
  backgroundCounts,
  presenceFrameOf,
  presenceTitle,
  SESSION_TITLE_MAX_CHARS,
  samePresence,
  sessionTitleOfMessages,
  sessionTitleOfText,
  type TuiSessionPresence,
} from "../../../src/tui/app/sessionPresence";
import { sessionFrame } from "../../frameFixtures";

const AT = "2026-11-22T00:00:00.000Z";

function userItem(text: string, turnId = "turn-1"): Omit<SessionItem, "seq"> {
  return {
    itemId: "user-1",
    status: "complete",
    createdAt: AT,
    turnId,
    payload: { kind: "user", text, images: [] },
  };
}

function turnEndItem(
  status: "complete" | "failed" | "interrupted" = "complete",
): Omit<SessionItem, "seq"> {
  return {
    itemId: "turn-1:end",
    status,
    createdAt: AT,
    turnId: "turn-1",
    payload: {
      kind: "turn-end",
      stepCount: 1,
      toolCalls: 0,
      ...(status === "interrupted"
        ? { interruption: { reason: "cancelled" as const, at: AT } }
        : {}),
      ...(status === "failed" ? { errorText: "boom" } : {}),
    },
  };
}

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

describe("sessionTitleOfText", () => {
  it("trims the first user text and keeps short titles intact", () => {
    expect(sessionTitleOfText("  修复登录问题  ")).toBe("修复登录问题");
  });

  it("returns undefined for empty input", () => {
    expect(sessionTitleOfText("   ")).toBeUndefined();
  });

  it("truncates by code point at the shared title limit", () => {
    const title = sessionTitleOfText("题".repeat(SESSION_TITLE_MAX_CHARS + 1));
    expect(Array.from(title ?? "")).toHaveLength(SESSION_TITLE_MAX_CHARS + 1);
    expect(title?.endsWith("…")).toBe(true);
  });
});

describe("sessionTitleOfMessages", () => {
  it("uses the first user message, ignoring assistant messages", () => {
    expect(
      sessionTitleOfMessages([
        { id: "a", role: "assistant", text: "reply", images: [], status: "complete" },
        { id: "u", role: "user", text: "实际标题", images: [], status: "complete" },
      ]),
    ).toBe("实际标题");
  });
});

describe("presenceFrameOf", () => {
  it("maps a user item to a title and turn start", () => {
    expect(presenceFrameOf(sessionFrame(1, userItem("后台任务")))).toMatchObject({
      kind: "user",
      conversationId: "conversation-1",
      seq: 1,
      title: "后台任务",
      turnId: "turn-1",
    });
  });

  it("maps turn-end statuses to Turn outcomes", () => {
    expect(presenceFrameOf(sessionFrame(1, turnEndItem("complete")))).toMatchObject({
      kind: "turn-end",
      outcome: "completed",
    });
    expect(presenceFrameOf(sessionFrame(1, turnEndItem("failed")))).toMatchObject({
      kind: "turn-end",
      outcome: "failed",
      errorText: "boom",
    });
    expect(presenceFrameOf(sessionFrame(1, turnEndItem("interrupted")))).toMatchObject({
      kind: "turn-end",
      outcome: "aborted",
    });
  });

  it("treats other turn items as progress for promoted turns", () => {
    expect(
      presenceFrameOf(
        sessionFrame(2, {
          itemId: "tool-1",
          status: "complete",
          createdAt: AT,
          turnId: "turn-1",
          messageId: "message-1",
          payload: { kind: "tool-call", toolCallId: "tool-1", toolName: "workspace.read" },
        }),
      ),
    ).toMatchObject({ kind: "turn-progress", turnId: "turn-1" });
  });

  it("ignores frames without a turn", () => {
    expect(
      presenceFrameOf(
        sessionFrame(3, {
          itemId: "compaction:1",
          status: "complete",
          createdAt: AT,
          payload: {
            kind: "compaction",
            summary: "摘要",
            throughSeq: 2,
            messageCount: 4,
            trigger: "auto",
          },
        }),
      ),
    ).toMatchObject({ kind: "other", seq: 3 });
  });
});

describe("backgroundCounts", () => {
  it("counts only non-active sessions and separates unseen completions", () => {
    const sessions = [
      presence("active", { status: "running", queued: 1, attention: true, outcome: "completed" }),
      presence("running", { status: "running", queued: 2 }),
      presence("done", { outcome: "completed", attention: true }),
      presence("failed", { outcome: "failed", attention: true }),
      presence("seen", { outcome: "completed" }),
    ];

    expect(backgroundCounts(sessions, "active")).toEqual({
      running: 1,
      queued: 2,
      failed: 1,
      done: 1,
    });
  });

  it("does not count a session as done while it is running again", () => {
    const sessions = [
      presence("background", { status: "running", outcome: "completed", attention: true }),
    ];

    expect(backgroundCounts(sessions, "active")).toMatchObject({ running: 1, done: 0 });
  });
});

describe("presenceTitle", () => {
  it("falls back to the conversation id prefix without a user text", () => {
    expect(presenceTitle(presence("abcdef1234567890"))).toBe("abcdef12");
    expect(presenceTitle(presence("abcdef1234567890", { title: "标题" }))).toBe("标题");
  });
});

describe("samePresence", () => {
  it("compares every displayed field in order", () => {
    const base = [presence("one", { title: "标题" })];
    expect(samePresence(base, [presence("one", { title: "标题" })])).toBe(true);
    expect(samePresence(base, [presence("one", { title: "标题", queued: 1 })])).toBe(false);
    expect(samePresence(base, [presence("one", { title: "标题" }), presence("two")])).toBe(false);
  });
});
