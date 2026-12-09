import type { ConversationMessage } from "@answra/shared";
import type { SequencedSessionMessage } from "@answra/shared/schema";
import { describe, expect, it } from "vitest";
import { decideCompaction, planCompaction } from "../../../src/core/context/compaction/plan";
import type { ContextCompactionRecord } from "../../../src/core/transcript/contextTranscript";

const TRIGGER_TOKENS = 10;
const RETAINED_USER_TOKENS = 20_000;
const SUMMARY_MAX_TOKENS = 100;

function message(
  id: string,
  text: string,
  role: "user" | "assistant" = "user",
  images: ConversationMessage["images"] = [],
  status: ConversationMessage["status"] = "complete",
): ConversationMessage {
  return {
    id,
    role,
    text,
    images,
    status,
  };
}

/** 每条消息占一个条目；`seq` 按数组顺序递增。 */
function sequenced(messages: readonly ConversationMessage[]): SequencedSessionMessage[] {
  return messages.map((item, index) => ({
    message: item,
    firstSeq: index + 1,
    lastSeq: index + 1,
  }));
}

function compaction(throughSeq: number, summary = "旧摘要"): ContextCompactionRecord {
  return {
    id: `compaction:${throughSeq}`,
    seq: throughSeq + 1,
    createdAt: "2026-11-13T00:00:00.000Z",
    summary,
    throughSeq,
    throughMessageId: `m${throughSeq}`,
    messageCount: throughSeq,
    trigger: "auto",
  };
}

function plan(
  messages: readonly ConversationMessage[],
  options: {
    compaction?: ContextCompactionRecord;
    triggerTokens?: number;
    finalRequestTokens?: number;
    force?: boolean;
    retainedUserTokens?: number;
    postCompactTarget?: number;
    activeMessageId?: string;
  } = {},
) {
  const retainedUserTokens = options.retainedUserTokens ?? RETAINED_USER_TOKENS;
  return planCompaction({
    view: {
      messages: sequenced(messages),
      ...(options.activeMessageId === undefined
        ? {}
        : { activeMessageId: options.activeMessageId }),
      finalRequestTokens: options.finalRequestTokens ?? TRIGGER_TOKENS,
      prunedToolCallIds: new Set(),
    },
    compaction: options.compaction,
    triggerTokens: options.triggerTokens ?? TRIGGER_TOKENS,
    retainedUserTokens,
    // 默认不让尾段吞掉消息：预算刚好只够摘要与保留用户消息。
    postCompactTarget: options.postCompactTarget ?? retainedUserTokens + SUMMARY_MAX_TOKENS + 1,
    summaryMaxTokens: SUMMARY_MAX_TOKENS,
    ...(options.force ? { force: true } : {}),
  });
}

describe("context compaction plan", () => {
  it("keeps messages untouched when the context is below budget", () => {
    expect(plan([message("m1", "短")], { triggerTokens: 100 })).toBeUndefined();
  });

  it("skips the budget gate only when compaction is forced", () => {
    const messages = [message("m1", "当前需求", "user")];

    expect(plan(messages, { triggerTokens: 100 })).toBeUndefined();
    expect(plan(messages, { triggerTokens: 100, force: true })?.messagesToSummarize).toHaveLength(
      1,
    );
  });

  it("summarizes the current user turn and the whole tool loop", () => {
    const messages = [
      message("m1", "修复这个 bug"),
      message("m2", "", "assistant"),
      message("m3", "", "assistant"),
      message("m4", "", "assistant"),
    ];

    const result = plan(messages, { triggerTokens: 1 });

    expect(result?.messagesToSummarize.map((entry) => entry.message.id)).toEqual([
      "m1",
      "m2",
      "m3",
      "m4",
    ]);
    expect(result?.retainedUserItemIds).toEqual(["m1"]);
    expect(result?.throughSeq).toBe(4);
    expect(result?.throughMessageId).toBe("m4");
  });

  it("retains recent user messages across an older compaction", () => {
    const messages = [
      message("m1", "原始任务"),
      message("m2", "第一次回答", "assistant"),
      message("m3", "工具步骤一", "assistant"),
      message("m4", "工具步骤二", "assistant"),
    ];

    const result = plan(messages, {
      compaction: compaction(2),
      triggerTokens: 1,
    });

    expect(result?.messagesToSummarize.map((entry) => entry.message.id)).toEqual(["m3", "m4"]);
    expect(result?.retainedUserItemIds).toEqual(["m1"]);
  });

  it("does not re-summarize messages already covered by the latest compaction", () => {
    const messages = [
      message("m1", "已压缩用户"),
      message("m2", "已压缩回答", "assistant"),
      message("m3", "新需求"),
      message("m4", "新回答", "assistant"),
      message("m5", "最新需求"),
      message("m6", "最新回答", "assistant"),
    ];

    const result = plan(messages, {
      compaction: compaction(2),
      triggerTokens: 1,
    });

    expect(result?.messagesToSummarize.map((entry) => entry.message.id)).toEqual([
      "m3",
      "m4",
      "m5",
      "m6",
    ]);
    expect(result?.retainedUserItemIds).toEqual(["m1", "m3", "m5"]);
  });

  it("keeps only user entry ids in the retained set", () => {
    const messages = [
      message("m1", "需求"),
      message("m2", "回答", "assistant"),
      message("m3", "补充需求"),
    ];

    const result = plan(messages, { triggerTokens: 1 });

    expect(result?.retainedUserItemIds).toEqual(["m1", "m3"]);
  });

  it("keeps a user message whole only when it fits the retention budget", () => {
    const messages = [message("m1", "x".repeat(4_000)), message("m2", "y".repeat(4_000))];

    const result = plan(messages, { retainedUserTokens: 100 });

    // 放不下的整条跳过，不复制正文，也就不会产生截断后的副本。
    expect(result?.retainedUserItemIds).toEqual([]);
  });

  it("drops the newest user message when it alone exceeds the retention budget", () => {
    // 长程任务的开场描述通常是最长的用户消息。当前实现按预算从新到旧装，
    // 超预算的消息整条跳过——于是最新的大任务描述只能由摘要转述承载。
    // 这条用例锁定该行为；若要改成「最新用户消息无条件保留」，必须同步改这里。
    const messages = [message("m1", "x".repeat(400)), message("m2", "长任务描述 ".repeat(400))];

    const result = plan(messages, { retainedUserTokens: 100, force: true });

    expect(result?.messagesToSummarize.map((entry) => entry.message.id)).toEqual(["m1", "m2"]);
    // 400 个 ASCII 字符 ≈ 100 token 刚好装下，最新的长消息因超预算被丢弃。
    expect(result?.retainedUserItemIds).toEqual(["m1"]);
  });

  it("uses the supplied retention budget instead of a fixed default", () => {
    const messages = [message("m1", "x".repeat(2_000))];

    expect(plan(messages, { retainedUserTokens: 100, force: true })?.retainedUserItemIds).toEqual(
      [],
    );
    expect(plan(messages, { retainedUserTokens: 1_000, force: true })?.retainedUserItemIds).toEqual(
      ["m1"],
    );
  });

  it("skips with insufficient-messages when the compaction already covers the transcript", () => {
    const messages = [message("m1", "已压缩")];

    expect(
      decideCompaction({
        view: {
          messages: sequenced(messages),
          finalRequestTokens: TRIGGER_TOKENS,
          prunedToolCallIds: new Set(),
        },
        compaction: compaction(1),
        triggerTokens: TRIGGER_TOKENS,
        retainedUserTokens: RETAINED_USER_TOKENS,
        postCompactTarget: RETAINED_USER_TOKENS + SUMMARY_MAX_TOKENS + 1,
        summaryMaxTokens: SUMMARY_MAX_TOKENS,
        force: true,
      }),
    ).toEqual({ status: "skip", reason: "insufficient-messages" });
  });

  it("allows manual compaction with a single pending user message", () => {
    const result = plan([message("m1", "当前需求")], { force: true });

    expect(result?.messagesToSummarize.map((entry) => entry.message.id)).toEqual(["m1"]);
    expect(result?.retainedUserItemIds).toEqual(["m1"]);
  });

  it("keeps a still-streaming message in the tail", () => {
    const messages = [
      message("m1", "旧需求"),
      message("m2", "正在生成", "assistant", [], "streaming"),
    ];

    const result = plan(messages, { triggerTokens: 1, activeMessageId: "m2" });

    expect(result?.messagesToSummarize.map((entry) => entry.message.id)).toEqual(["m1"]);
    expect(result?.messagesToKeep.map((entry) => entry.message.id)).toEqual(["m2"]);
    expect(result?.throughSeq).toBe(1);
  });

  it("keeps a budgeted tail when post-compaction target leaves room", () => {
    const messages = [message("m1", "旧需求"), message("m2", "最近需求")];

    const result = plan(messages, {
      triggerTokens: 1,
      postCompactTarget: RETAINED_USER_TOKENS + SUMMARY_MAX_TOKENS + 100_000,
    });

    expect(result).toBeUndefined();
    const withBiggerSummary = plan(messages, {
      triggerTokens: 1,
      postCompactTarget: RETAINED_USER_TOKENS + SUMMARY_MAX_TOKENS + 1,
    });
    expect(withBiggerSummary?.messagesToKeep).toEqual([]);
  });

  it("uses finalRequestTokens instead of estimating the raw transcript again", () => {
    const messages = [message("m1", "x".repeat(4_000))];

    expect(plan(messages, { triggerTokens: 100, finalRequestTokens: 50 })).toBeUndefined();
    expect(
      plan(messages, { triggerTokens: 100, finalRequestTokens: 100 })?.messagesToSummarize.map(
        (entry) => entry.message.id,
      ),
    ).toEqual(["m1"]);
  });
});
