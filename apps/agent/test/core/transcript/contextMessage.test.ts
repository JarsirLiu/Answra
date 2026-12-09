import type { SequencedSessionMessage, SessionItem } from "@answra/shared/schema";
import { describe, expect, it } from "vitest";
import type { SequencedContextMessage } from "../../../src/core/transcript/contextMessage";
import { attachModelContent } from "../../../src/core/transcript/contextMessage";

const AT = "2026-12-09T10:00:00.000Z";

function message(parts?: SequencedSessionMessage["message"]["parts"]): SequencedSessionMessage {
  return {
    message: {
      id: "run-1",
      role: "assistant",
      text: "做完了",
      images: [],
      status: "complete",
      ...(parts === undefined ? {} : { parts }),
    },
    firstSeq: 1,
    lastSeq: 2,
  };
}

function toolResult(toolCallId: string, modelContent?: string): SessionItem {
  return {
    seq: 2,
    itemId: `${toolCallId}:result`,
    status: "complete",
    createdAt: AT,
    payload: {
      kind: "tool-result",
      toolCallId,
      outcome: "output",
      output: { ok: true },
      ...(modelContent === undefined ? {} : { modelContent }),
    },
  };
}

describe("attachModelContent", () => {
  it("attaches the model-visible text only to the matching tool part", () => {
    const entries = [
      message([
        { id: "text-1", kind: "text", text: "看一下", state: "completed" },
        {
          id: "call-1",
          kind: "tool",
          toolCallId: "call-1",
          toolName: "Grep",
          state: "completed",
          input: { pattern: "x" },
        },
        {
          id: "call-2",
          kind: "tool",
          toolCallId: "call-2",
          toolName: "Read",
          state: "completed",
          input: { file_path: "a.ts" },
        },
      ]),
    ];

    const [entry] = attachModelContent(entries, [toolResult("call-1", "a.ts:1:x")]);

    expect(entry?.message.parts?.[0]).toMatchObject({ id: "text-1" });
    expect(entry?.message.parts?.[1]).toMatchObject({
      toolCallId: "call-1",
      modelContent: "a.ts:1:x",
    });
    expect(entry?.message.parts?.[2]).not.toHaveProperty("modelContent");
  });

  it("returns messages without parts and without matching results unchanged", () => {
    const withoutParts = message();
    const withoutMatch = message([
      {
        id: "call-1",
        kind: "tool",
        toolCallId: "call-1",
        toolName: "Grep",
        state: "completed",
        input: { pattern: "x" },
      },
    ]);

    expect(attachModelContent([withoutParts], [toolResult("call-1", "x")])[0]).toBe(withoutParts);
    expect(
      attachModelContent([withoutMatch], [toolResult("call-2", "x")])[0]?.message.parts,
    ).toEqual(withoutMatch.message.parts);
  });

  it("copies the entries when no result carries model-visible text", () => {
    const entries = [message(), message()];

    const attached: SequencedContextMessage[] = attachModelContent(entries, [toolResult("call-1")]);

    expect(attached).toEqual(entries);
    expect(attached).not.toBe(entries);
  });
});
