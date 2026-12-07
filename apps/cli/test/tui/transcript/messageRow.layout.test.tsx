import type { ConversationViewMessage } from "@answra/ui/conversation-view";
import { Box } from "ink";
import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";
import { MessageRow } from "../../../src/tui/transcript/MessageRow";
import { MarkdownColumnsContext } from "../../../src/tui/transcript/markdown/columns";
import { estimateMessageHeight } from "../../../src/tui/transcript/virtualLayout";

/** 与 `ink-testing-library` 的 `stdout.columns` 保持一致，估算与渲染才可比。 */
const COLUMNS = 100;

function renderedRows(frame: string): number {
  return (frame.endsWith("\n") ? frame.slice(0, -1) : frame).split("\n").length;
}

function textPart(id: string, text: string) {
  return { id, kind: "text" as const, text, state: "completed" as const };
}

function reasoningPart(id: string, text: string) {
  return { id, kind: "reasoning" as const, text, state: "completed" as const };
}

function readPart() {
  return {
    id: "tool-1",
    kind: "tool" as const,
    toolCallId: "tool-1",
    toolName: "Read",
    state: "completed" as const,
    input: { file_path: "src/a.ts" },
    output: {
      type: "text",
      filePath: "src/a.ts",
      content: "x",
      numLines: 1,
      startLine: 1,
      totalLines: 1,
    },
  };
}

function assistant(parts: ConversationViewMessage["parts"], text = ""): ConversationViewMessage {
  return {
    id: "assistant-1",
    role: "assistant",
    text,
    status: "complete",
    images: [],
    parts,
  };
}

interface LayoutCase {
  readonly name: string;
  readonly message: ConversationViewMessage;
  readonly expandThinking?: boolean;
}

const CASES: readonly LayoutCase[] = [
  {
    name: "a text block with the newlines a model appends",
    message: assistant([textPart("text-1", "收尾说明\n\n\n\n\n")]),
  },
  {
    name: "a text block before and after a tool call",
    message: assistant([
      textPart("text-1", "先看一下"),
      readPart(),
      textPart("text-2", "收尾说明"),
    ]),
  },
  {
    name: "a fenced code block with blank lines inside",
    message: assistant([textPart("text-1", "```\na\n\n\nb\n```\n\ntail")]),
  },
  {
    name: "a GFM table",
    message: assistant([textPart("text-1", "| A | B |\n| --- | --- |\n| 1 | 2 |")]),
  },
  {
    name: "legacy assistant text without parts",
    message: assistant(undefined, "hello\n\n"),
  },
  {
    name: "a collapsed reasoning block",
    message: assistant([reasoningPart("reasoning-1", "先想一想\n\n")]),
  },
  {
    name: "an expanded reasoning block",
    message: assistant([reasoningPart("reasoning-1", "先想一想\n\n下一句")]),
    expandThinking: true,
  },
  {
    name: "a user message",
    message: {
      id: "user-1",
      role: "user",
      text: "看看这个\n\n\n",
      status: "complete",
      images: [],
      parts: [],
    },
  },
];

describe("message layout parity", () => {
  for (const { name, message, expandThinking = false } of CASES) {
    it(`renders exactly the rows the layout estimates for ${name}`, () => {
      const instance = render(
        <MarkdownColumnsContext.Provider value={COLUMNS}>
          <Box flexDirection="column" width={COLUMNS}>
            <MessageRow expandThinking={expandThinking} message={message} />
          </Box>
        </MarkdownColumnsContext.Provider>,
      );

      expect(renderedRows(instance.lastFrame() ?? "")).toBe(
        estimateMessageHeight(message, COLUMNS, expandThinking),
      );
      instance.unmount();
    });
  }
});
