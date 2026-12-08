import { describe, expect, it } from "vitest";
import { parseSessionStatePayload } from "../../../../src/core/transcript/persistence/sessionRecord";

const CREATED_AT = "2026-12-03T00:00:00.000Z";

const legacyUsage = {
  contextWindow: 256_000,
  usedTokens: 91_050,
  source: "provider" as const,
  inputLimit: 216_000,
  compactAt: 216_000,
  pruneAt: 172_000,
  pruneTarget: 40_000,
  updatedAt: CREATED_AT,
};

describe("parseSessionStatePayload", () => {
  it("drops budget fields from usage written before the display DTO was slimmed", () => {
    const parsed = parseSessionStatePayload({
      schemaVersion: 1,
      conversationId: "conversation-1",
      snapshot: {
        conversationId: "conversation-1",
        contextUsage: legacyUsage,
      },
      contextState: { checkpoints: [], usage: legacyUsage },
    });

    const expected = {
      contextWindow: 256_000,
      usedTokens: 91_050,
      source: "provider",
      updatedAt: CREATED_AT,
    };
    expect(parsed.snapshot.contextUsage).toEqual(expected);
    expect(parsed.contextState?.usage).toEqual(expected);
  });

  it("round-trips summary omission metadata while keeping legacy checkpoints readable", () => {
    const legacy = {
      summary: "旧摘要",
      throughMessageId: "m1",
      createdAt: CREATED_AT,
      messageCount: 3,
    };
    const parsed = parseSessionStatePayload({
      schemaVersion: 1,
      conversationId: "conversation-1",
      snapshot: { conversationId: "conversation-1" },
      contextState: {
        checkpoints: [{ ...legacy, omittedMessages: 4, summaryInputTruncated: true }, legacy],
      },
    });

    expect(parsed.contextState?.checkpoints).toHaveLength(2);
    expect(parsed.contextState?.checkpoints[0]).toMatchObject({
      omittedMessages: 4,
      summaryInputTruncated: true,
    });
    expect(parsed.contextState?.checkpoints[1]?.omittedMessages).toBeUndefined();
  });
});
