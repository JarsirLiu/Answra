import type { ModelMessage } from "ai";
import { describe, expect, it } from "vitest";
import { ContextLimitExceededError, resolveContextBudget } from "../../../src/core/context/budget";
import { buildCurrentTimeContext } from "../../../src/core/context/currentTime";
import { PRUNED_TOOL_RESULT_TEXT } from "../../../src/core/context/pruning/clearedResult";
import { trimContextRequest } from "../../../src/core/context/trim";

const BUDGET = resolveContextBudget({
  maxInputTokens: 2_950,
  outputReserveTokens: 50,
  safetyTokens: 100,
  fixedOverheadTokens: 100,
  compactAt: 2_000,
  pruneAt: 500,
  pruneTarget: 100,
  minPruneSaving: 400,
  postCompactTarget: 1_200,
  retainedUserTokens: 200,
  summaryMaxTokens: 200,
});

function message(role: "user" | "assistant", content: string): ModelMessage {
  return { role, content };
}

function timeReminder(): ModelMessage {
  return {
    role: "user",
    content: [
      { type: "text", text: buildCurrentTimeContext({ now: new Date(0), timeZone: "UTC" }) },
    ],
  };
}

function toolResultText(message: ModelMessage | undefined): string | undefined {
  if (message === undefined || typeof message.content === "string") return undefined;
  for (const part of message.content) {
    if (part.type !== "tool-result") continue;
    if (part.output.type === "text" || part.output.type === "error-text") return part.output.value;
  }
  return undefined;
}

describe("context trimming", () => {
  it("drops the oldest complete turn until the request fits the input limit", () => {
    const request = {
      system: "",
      messages: [
        message("user", "a".repeat(4_000)),
        message("assistant", "b".repeat(4_000)),
        message("user", "c".repeat(4_000)),
      ],
    };

    const result = trimContextRequest(request, BUDGET);

    expect(result.messages).toEqual([message("user", "c".repeat(4_000))]);
  });

  it("trims to a soft target while preserving the leading summary message", () => {
    const request = {
      system: "",
      messages: [
        message("user", "summary"),
        message("user", "a".repeat(4_000)),
        message("assistant", "b".repeat(4_000)),
        message("user", "current"),
      ],
    };

    const result = trimContextRequest(request, BUDGET, {
      targetTokens: 1_200,
      preserveLeadingMessages: 1,
    });

    expect(result.messages).toEqual([message("user", "summary"), message("user", "current")]);
  });

  it("truncates the newest user message with a marker instead of failing", () => {
    const request = {
      system: "",
      messages: [message("user", "a".repeat(12_000))],
    };

    const result = trimContextRequest(request, BUDGET);

    expect(result.messages).toHaveLength(1);
    const [current] = result.messages;
    expect(typeof current?.content).toBe("string");
    expect(current?.content).toContain("[内容因上下文上限被截断]");
    expect(result.system).toContain("[上下文超限：已省略或截断较早内容");
  });

  it("keeps the original request when it already fits", () => {
    const request = {
      system: "sys",
      messages: [message("user", "hello")],
    };

    expect(trimContextRequest(request, BUDGET)).toBe(request);
  });

  it("drops the current turn's own exchange units when no older turn remains", () => {
    const request = {
      system: "",
      messages: [
        message("user", "a".repeat(8_000)),
        message("assistant", "b".repeat(8_000)),
        timeReminder(),
      ],
    };

    const result = trimContextRequest(request, BUDGET);

    expect(result.messages).toEqual([message("user", "a".repeat(8_000)), timeReminder()]);
    expect(result.system).toContain("[上下文超限：已省略或截断较早内容");
  });

  it("drops only the oldest real turn when a time reminder trails the current turn", () => {
    const request = {
      system: "",
      messages: [
        message("user", "a".repeat(4_000)),
        message("assistant", "b".repeat(4_000)),
        message("user", "c".repeat(4_000)),
        timeReminder(),
      ],
    };

    const result = trimContextRequest(request, BUDGET);

    expect(result.messages).toEqual([message("user", "c".repeat(4_000)), timeReminder()]);
  });

  it("clears a tool result before dropping its call pair", () => {
    const toolCall: ModelMessage = {
      role: "assistant",
      content: [
        { type: "tool-call", toolCallId: "call-1", toolName: "read", input: { path: "a.ts" } },
      ],
    };
    const toolResult: ModelMessage = {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "call-1",
          toolName: "read",
          output: { type: "text", value: "x".repeat(16_000) },
        },
      ],
    };
    const request = {
      system: "",
      messages: [message("user", "当前需求"), toolCall, toolResult, message("assistant", "done")],
    };

    const result = trimContextRequest(request, BUDGET);

    expect(result.messages).toHaveLength(4);
    expect(result.messages[1]).toEqual(toolCall);
    expect(toolResultText(result.messages[2])).toBe(PRUNED_TOOL_RESULT_TEXT);
    expect(result.system).toContain("[上下文超限：已省略或截断较早内容");
  });

  it("drops turns only after every tool result has been cleared", () => {
    const toolCall: ModelMessage = {
      role: "assistant",
      content: [
        { type: "tool-call", toolCallId: "call-1", toolName: "read", input: { path: "a.ts" } },
      ],
    };
    const toolResult: ModelMessage = {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "call-1",
          toolName: "read",
          output: { type: "text", value: "x".repeat(8_000) },
        },
      ],
    };
    const request = {
      system: "",
      messages: [
        message("user", "a".repeat(8_000)),
        message("assistant", "b".repeat(8_000)),
        message("user", "c".repeat(8_000)),
        toolCall,
        toolResult,
      ],
    };

    const result = trimContextRequest(request, BUDGET);

    expect(result.messages).toHaveLength(3);
    expect(result.messages[0]).toEqual(message("user", "c".repeat(8_000)));
    expect(toolResultText(result.messages[2])).toBe(PRUNED_TOOL_RESULT_TEXT);
  });

  it("clears a protected tool result instead of truncating its text", () => {
    const request = {
      system: "",
      messages: [
        {
          role: "tool" as const,
          content: [
            {
              type: "tool-result" as const,
              toolCallId: "call-1",
              toolName: "read",
              output: { type: "text" as const, value: "y".repeat(16_000) },
            },
          ],
        },
      ],
    };

    const result = trimContextRequest(request, BUDGET, { preserveLeadingMessages: 1 });

    const [only] = result.messages;
    expect(only?.role).toBe("tool");
    expect(only).not.toBe(request.messages[0]);
    expect(toolResultText(only)).toBe(PRUNED_TOOL_RESULT_TEXT);
    expect(JSON.stringify(only)).not.toContain("[内容因上下文上限被截断]");
  });

  it("fails closed when non-text payloads alone exceed the input limit", () => {
    const request = {
      system: "",
      messages: [
        {
          role: "user" as const,
          content: [
            { type: "image" as const, image: "AAAA", mediaType: "image/png" },
            { type: "image" as const, image: "BBBB", mediaType: "image/png" },
            { type: "image" as const, image: "CCCC", mediaType: "image/png" },
            { type: "image" as const, image: "DDDD", mediaType: "image/png" },
          ],
        },
      ],
    };

    expect(() => trimContextRequest(request, BUDGET)).toThrow(ContextLimitExceededError);
  });

  it("treats a real user message with an appended time reminder as a turn start", () => {
    const request = {
      system: "",
      messages: [
        message("user", "a".repeat(4_000)),
        message("assistant", "b".repeat(4_000)),
        {
          role: "user" as const,
          content: [
            { type: "text" as const, text: "c".repeat(4_000) },
            {
              type: "text" as const,
              text: buildCurrentTimeContext({ now: new Date(0), timeZone: "UTC" }),
            },
          ],
        },
      ],
    };

    const result = trimContextRequest(request, BUDGET);

    expect(result.messages).toEqual([request.messages[2]]);
  });
});
