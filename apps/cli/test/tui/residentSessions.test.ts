import type { ConversationModelConfig } from "@answra/shared";
import { describe, expect, it } from "vitest";
import type { TuiSessionPresence } from "../../src/tui/app/sessionPresence";
import {
  isReclaimable,
  type ResidentSessionFacts,
  ResidentSessions,
} from "../../src/tui/residentSessions";

const model: ConversationModelConfig = {
  chat: { baseUrl: "http://127.0.0.1:1234/v1", model: "chat", auth: "local" },
  answer: { baseUrl: "http://127.0.0.1:1234/v1", model: "chat", auth: "local" },
};

const otherModel: ConversationModelConfig = {
  chat: { baseUrl: "http://127.0.0.1:1234/v1", model: "other", auth: "local" },
  answer: { baseUrl: "http://127.0.0.1:1234/v1", model: "other", auth: "local" },
};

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

function facts(
  conversationId: string,
  overrides: Partial<ResidentSessionFacts> = {},
): ResidentSessionFacts {
  return {
    conversationId,
    presence: presence(conversationId),
    sessionBusy: false,
    releasable: true,
    messageCount: 2,
    ...overrides,
  };
}

describe("isReclaimable", () => {
  it("accepts an idle session that still exists in history", () => {
    expect(isReclaimable(facts("conversation-1"))).toBe(true);
  });

  it("keeps a session whose presence is not published yet", () => {
    expect(isReclaimable(facts("conversation-1", { presence: undefined }))).toBe(false);
  });

  it("keeps a running or cancelling session", () => {
    expect(
      isReclaimable(
        facts("conversation-1", { presence: presence("conversation-1", { status: "running" }) }),
      ),
    ).toBe(false);
    expect(
      isReclaimable(
        facts("conversation-1", { presence: presence("conversation-1", { status: "cancelling" }) }),
      ),
    ).toBe(false);
  });

  it("keeps a session with queued prompts", () => {
    expect(
      isReclaimable(
        facts("conversation-1", { presence: presence("conversation-1", { queued: 1 }) }),
      ),
    ).toBe(false);
  });

  it("keeps an unread background completion", () => {
    expect(
      isReclaimable(
        facts("conversation-1", { presence: presence("conversation-1", { attention: true }) }),
      ),
    ).toBe(false);
  });

  it("keeps a session that is sending or compacting", () => {
    expect(isReclaimable(facts("conversation-1", { sessionBusy: true }))).toBe(false);
  });

  it("keeps a session whose host cannot release its runtime", () => {
    expect(isReclaimable(facts("conversation-1", { releasable: false }))).toBe(false);
  });

  it("keeps a session without persisted messages", () => {
    expect(isReclaimable(facts("conversation-1", { messageCount: 0 }))).toBe(false);
    expect(isReclaimable(facts("conversation-1", { messageCount: undefined }))).toBe(false);
  });
});

describe("ResidentSessions", () => {
  it("rejects a limit that cannot hold even one session", () => {
    expect(() => new ResidentSessions(0)).toThrow("常驻会话上限必须是正整数。");
    expect(() => new ResidentSessions(1.5)).toThrow("常驻会话上限必须是正整数。");
  });

  it("reclaims nothing while the residents fit", () => {
    const residents = new ResidentSessions(3);
    residents.touch("a");
    residents.touch("b");

    expect(residents.planReclaims([facts("a"), facts("b")], "a")).toEqual([]);
  });

  it("reclaims the least recently used session first", () => {
    const residents = new ResidentSessions(3);
    residents.touch("a");
    residents.touch("b");
    residents.touch("c");
    residents.touch("a");

    // 最近使用顺序 b < c < a；腾一个位置时回收 b（a 是活动会话）。
    expect(residents.planReclaims([facts("a"), facts("b"), facts("c")], "a")).toEqual(["b"]);
  });

  it("never reclaims the active session", () => {
    const residents = new ResidentSessions(2);
    residents.touch("a");
    residents.touch("b");

    // a 最久未用，但它正是活动会话；只能回收 b。
    expect(residents.planReclaims([facts("a"), facts("b")], "a")).toEqual(["b"]);
  });

  it("reclaims every session beyond the limit when the residents already overflow", () => {
    const residents = new ResidentSessions(2);
    residents.touch("a");
    residents.touch("b");
    residents.touch("c");

    expect(residents.planReclaims([facts("a"), facts("b"), facts("c")], "c")).toEqual(["a", "b"]);
  });

  it("returns nothing when no candidate can be reclaimed", () => {
    const residents = new ResidentSessions(1);
    residents.touch("a");
    residents.touch("b");

    const busy = facts("b", { sessionBusy: true });

    expect(residents.planReclaims([facts("a", { messageCount: 0 }), busy], "c")).toEqual([]);
  });

  it("orders never-touched sessions before touched ones without relying on clock ties", () => {
    const residents = new ResidentSessions(2);
    residents.touch("b");

    // a 从未记录使用，排在 b 之前；顺序完全由序号决定，没有墙钟并列。
    expect(residents.planReclaims([facts("a"), facts("b")], undefined)).toEqual(["a"]);
  });

  it("forgets usage order and model memory independently", () => {
    const residents = new ResidentSessions(2);
    residents.touch("a");
    residents.rememberModel("a", model);

    residents.forget("a");

    expect(residents.modelOf("a")).toBeUndefined();
    residents.touch("a");
    residents.touch("b");
    expect(residents.planReclaims([facts("a"), facts("b")], undefined)).toEqual(["a"]);
  });

  it("keeps the remembered model across reclamation decisions", () => {
    const residents = new ResidentSessions(1);
    residents.rememberModel("a", model);
    residents.rememberModel("b", otherModel);

    expect(residents.modelOf("a")).toBe(model);
    expect(residents.modelOf("b")).toBe(otherModel);

    residents.clear();

    expect(residents.modelOf("a")).toBeUndefined();
  });
});
