import type { ConversationMessage } from "@answra/shared";
import type { ModelMessage } from "ai";
import { describe, expect, it } from "vitest";
import {
  estimateContextRequestTokens,
  estimateContextRequestTokensWithAnchor,
  estimateMessageTokens,
  estimateTextTokens,
  resolveContextTokenEstimate,
  truncateTextToTokenBudget,
} from "../../../src/core/context/tokenEstimate";

function message(overrides: Partial<ConversationMessage> = {}): ConversationMessage {
  return {
    id: "m1",
    role: "assistant",
    text: "",
    images: [],
    status: "complete",
    ...overrides,
  };
}

describe("context token estimate", () => {
  it("does not count message text twice when parts are present", () => {
    expect(
      estimateMessageTokens(
        message({
          text: "x".repeat(400),
          parts: [{ id: "p1", kind: "text", text: "abcd", state: "completed" }],
        }),
      ),
    ).toBe(1);
  });

  it("counts images conservatively", () => {
    expect(
      estimateMessageTokens(
        message({
          images: [{ name: "capture.png", dataUrl: "data:image/png;base64,AAAA" }],
        }),
      ),
    ).toBe(2_000);
  });

  it("counts the output a failed tool part keeps for the model", () => {
    const part = {
      id: "p1",
      kind: "tool" as const,
      toolCallId: "call-1",
      toolName: "RunCommand",
      state: "failed" as const,
      input: {},
      errorText: "命令退出码 1",
    };
    const withOutput = estimateMessageTokens(
      message({ parts: [{ ...part, output: "x".repeat(400) }] }),
    );

    expect(withOutput).toBe(
      estimateTextTokens("RunCommand") +
        estimateTextTokens("{}") +
        estimateTextTokens("x".repeat(400)),
    );
  });

  it("counts the budgeted model content instead of the raw tool output", () => {
    const part = {
      id: "p1",
      kind: "tool" as const,
      toolCallId: "call-1",
      toolName: "Grep",
      state: "completed" as const,
      input: { pattern: "httpUrl" },
      output: { type: "content", files: [{ path: "bundle.js", lines: ["x".repeat(400_000)] }] },
      modelContent: "x".repeat(400),
    };

    expect(estimateMessageTokens(message({ parts: [part] }))).toBe(
      estimateTextTokens("Grep") +
        estimateTextTokens('{"pattern":"httpUrl"}') +
        estimateTextTokens("x".repeat(400)),
    );
  });

  it("estimates the final model request including system and tool results", () => {
    expect(
      estimateContextRequestTokens({
        system: "abcd",
        messages: [
          { role: "user", content: "abcd" },
          {
            role: "assistant",
            content: [
              {
                type: "tool-result",
                toolCallId: "call-1",
                toolName: "read",
                output: { type: "text", value: "x".repeat(400) },
              },
            ],
          },
        ],
      }),
    ).toBe(103);
  });

  it("does not count a failed tool result's stale output as context", () => {
    const failed = estimateContextRequestTokens({
      system: "",
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "tool-result",
              toolCallId: "call-1",
              toolName: "read",
              output: { type: "error-text", value: "failed" },
            },
          ],
        },
      ],
    });
    const completed = estimateContextRequestTokens({
      system: "",
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "tool-result",
              toolCallId: "call-1",
              toolName: "read",
              output: { type: "text", value: "x".repeat(4_000) },
            },
          ],
        },
      ],
    });

    expect(failed).toBeLessThan(completed);
  });

  it("truncates text to the same conservative token budget", () => {
    const ascii = "x".repeat(400);
    expect(truncateTextToTokenBudget(ascii, 50)).toBe("x".repeat(200));
    expect(estimateTextTokens(truncateTextToTokenBudget(ascii, 50))).toBe(50);
    expect(truncateTextToTokenBudget("中文内容", 2)).toBe("中文");
    expect(truncateTextToTokenBudget("中文内容", 0)).toBe("");
  });

  it("uses the provider measurement as the base and only estimates new messages", () => {
    const covered: ModelMessage[] = [{ role: "user", content: "x".repeat(400) }];
    const anchor = {
      inputTokens: 900,
      estimatedTokens: 100,
      coveredMessages: 1,
      createdAt: "2026-12-03T00:00:00.000Z",
    };

    expect(estimateContextRequestTokensWithAnchor({ system: "", messages: covered }, anchor)).toBe(
      900,
    );
    const next = {
      system: "",
      messages: [...covered, { role: "user" as const, content: "x".repeat(40) }],
    };
    expect(estimateContextRequestTokensWithAnchor(next, anchor)).toBe(910);
    expect(resolveContextTokenEstimate(next, anchor)).toEqual({
      tokens: 910,
      measuredTokens: 900,
    });
  });

  it("falls back to the raw estimate plus the fixed offset when the prefix changed", () => {
    const anchor = {
      inputTokens: 900,
      estimatedTokens: 100,
      coveredMessages: 1,
      createdAt: "2026-12-03T00:00:00.000Z",
    };
    const changed = { system: "", messages: [{ role: "user" as const, content: "y".repeat(800) }] };

    expect(estimateContextRequestTokensWithAnchor(changed, anchor)).toBe(1_000);
    expect(resolveContextTokenEstimate(changed, anchor)).toEqual({ tokens: 1_000 });
  });

  it("invalidates the anchor when system or tools change", () => {
    const anchor = {
      inputTokens: 900,
      estimatedTokens: 101,
      coveredMessages: 1,
      createdAt: "2026-12-03T00:00:00.000Z",
    };
    const changedSystem = {
      system: "abcdefgh",
      messages: [{ role: "user" as const, content: "x".repeat(400) }],
    };

    // 原始估算 2 + 100，回退偏移 900 - 101 = 799。
    expect(estimateContextRequestTokensWithAnchor(changedSystem, anchor)).toBe(901);
  });

  it("falls back when the anchored messages are no longer projected", () => {
    const anchor = {
      inputTokens: 900,
      estimatedTokens: 200,
      coveredMessages: 2,
      createdAt: "2026-12-03T00:00:00.000Z",
    };
    const shortened = {
      system: "",
      messages: [{ role: "user" as const, content: "x".repeat(400) }],
    };

    expect(estimateContextRequestTokensWithAnchor(shortened, anchor)).toBe(800);
  });

  it("keeps the raw estimate when the anchor has no usable measurement", () => {
    const request = { system: "", messages: [{ role: "user" as const, content: "x".repeat(400) }] };
    const invalid = {
      inputTokens: 900,
      estimatedTokens: 0,
      coveredMessages: 1,
      createdAt: "2026-12-03T00:00:00.000Z",
    };

    expect(estimateContextRequestTokensWithAnchor(request, undefined)).toBe(100);
    expect(estimateContextRequestTokensWithAnchor(request, invalid)).toBe(100);
  });
});
