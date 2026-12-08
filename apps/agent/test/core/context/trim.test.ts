import type { ModelMessage } from "ai";
import { describe, expect, it } from "vitest";
import { ContextLimitExceededError, resolveContextBudget } from "../../../src/core/context/budget";
import { buildCurrentTimeContext } from "../../../src/core/context/currentTime";
import { trimContextRequest } from "../../../src/core/context/trim";

const BUDGET = resolveContextBudget({
  maxInputTokens: 2_950,
  maxOutputTokens: 50,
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

  it("fails closed when the current request alone exceeds the input limit", () => {
    const request = {
      system: "",
      messages: [message("user", "a".repeat(12_000))],
    };

    expect(() => trimContextRequest(request, BUDGET)).toThrow(ContextLimitExceededError);
  });

  it("keeps the original request when it already fits", () => {
    const request = {
      system: "sys",
      messages: [message("user", "hello")],
    };

    expect(trimContextRequest(request, BUDGET)).toBe(request);
  });

  it("fails closed instead of deleting the only turn when a time reminder trails the request", () => {
    const request = {
      system: "",
      messages: [
        message("user", "a".repeat(8_000)),
        message("assistant", "b".repeat(8_000)),
        timeReminder(),
      ],
    };

    // 时间提醒不是回合起点；不能把它当成「下一轮」，把整段当前对话删光。
    expect(() => trimContextRequest(request, BUDGET)).toThrow(ContextLimitExceededError);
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
