import type { ConversationMessage } from "@answra/shared";
import { describe, expect, it } from "vitest";
import { planSummaryInput } from "../../../src/core/context/compaction/summaryInput";
import { estimateTextTokens } from "../../../src/core/context/tokenEstimate";

function message(id: string, text: string): ConversationMessage {
  return { id, role: "user", text, images: [], status: "complete" };
}

const NONE = new Set<string>();

describe("summary input planning", () => {
  it("selects the newest messages that fit and counts the rest as omitted", () => {
    const messages = [
      message("m1", "a".repeat(400)),
      message("m2", "b".repeat(400)),
      message("m3", "c".repeat(400)),
      message("m4", "d".repeat(400)),
    ];

    const plan = planSummaryInput({ messages, prunedToolCallIds: NONE, transcriptTokens: 250 });

    expect(plan.includedMessages).toBe(2);
    expect(plan.omittedMessages).toBe(2);
    expect(plan.truncatedNewest).toBe(false);
    expect(plan.transcript).toContain("c".repeat(400));
    expect(plan.transcript).toContain("d".repeat(400));
    expect(plan.transcript).not.toContain("a".repeat(400));
  });

  it("truncates the newest block instead of omitting everything", () => {
    const messages = [message("m1", "x".repeat(4_000))];

    const plan = planSummaryInput({ messages, prunedToolCallIds: NONE, transcriptTokens: 200 });

    expect(plan.includedMessages).toBe(1);
    expect(plan.omittedMessages).toBe(0);
    expect(plan.truncatedNewest).toBe(true);
    expect(plan.transcript).toContain("[摘要输入因长度限制已截断]");
    expect(estimateTextTokens(plan.transcript)).toBeLessThanOrEqual(200);
  });

  it("returns an empty transcript for an empty message list", () => {
    expect(
      planSummaryInput({ messages: [], prunedToolCallIds: NONE, transcriptTokens: 100 }),
    ).toEqual({
      transcript: "",
      includedMessages: 0,
      omittedMessages: 0,
      truncatedNewest: false,
    });
  });
});
