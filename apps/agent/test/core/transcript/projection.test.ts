import type { ConversationMessage } from "@answra/shared";
import { describe, expect, it } from "vitest";
import { projectConversationMessages } from "../../../src/core/transcript/projection";
import { TOOL_OUTPUT_FALLBACK_MAX_CHARS } from "../../../src/core/transcript/toolOutputText";

const messages: ConversationMessage[] = [
  {
    id: "user-1",
    role: "user",
    audience: { kind: "user" },
    text: "帮我整理简历",
    images: [],
    status: "complete",
  },
  {
    id: "run-1",
    role: "assistant",
    authorAgentId: "candidate",
    audience: { kind: "user" },
    text: "我先看一遍。",
    images: [],
    status: "complete",
    reasoning: "内部推理",
    parts: [
      { id: "text-1", kind: "text", text: "我先看一遍。", state: "completed" },
      {
        id: "tool-1",
        kind: "tool",
        toolCallId: "tool-1",
        toolName: "Read",
        state: "completed",
        input: { file_path: "resume.md" },
        output: "resume",
      },
    ],
  },
  {
    id: "handoff-1",
    role: "assistant",
    authorAgentId: "candidate",
    audience: { kind: "bot", agentId: "intake" },
    text: "请接管整理",
    images: [],
    status: "complete",
    parts: [],
  },
];

describe("conversation projection", () => {
  it("renders a handoff as a user message for its target without leaking tools", () => {
    const projected = projectConversationMessages({
      messages,
      viewerAgentId: "intake",
      agentNames: new Map([["candidate", "候选人"]]),
    });

    expect(projected).toEqual([
      { role: "user", content: [{ type: "text", text: "帮我整理简历" }] },
      { role: "assistant", content: "我先看一遍。" },
      { role: "user", content: "【来自候选人的交接】\n请接管整理" },
    ]);
    expect(JSON.stringify(projected)).not.toContain("resume.md");
    expect(JSON.stringify(projected)).not.toContain("内部推理");
  });

  it("keeps the author's own tool replay and shows its handoff as assistant text", () => {
    const projected = projectConversationMessages({
      messages,
      viewerAgentId: "candidate",
    });

    expect(projected[1]).toEqual({
      role: "assistant",
      content: [
        { type: "text", text: "我先看一遍。" },
        {
          type: "tool-call",
          toolCallId: "tool-1",
          toolName: "Read",
          input: { file_path: "resume.md" },
        },
      ],
    });
    expect(projected[2]).toEqual({
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "tool-1",
          toolName: "Read",
          output: { type: "text", value: "resume" },
        },
      ],
    });
    expect(projected[3]).toEqual({ role: "assistant", content: "请接管整理" });
  });

  it("projects a failed tool result as an error but keeps its output text", () => {
    const failed: ConversationMessage[] = [
      {
        id: "run-2",
        role: "assistant",
        authorAgentId: "coding.engineer",
        audience: { kind: "user" },
        text: "",
        images: [],
        status: "complete",
        parts: [
          {
            id: "tool-2",
            kind: "tool",
            toolCallId: "tool-2",
            toolName: "RunCommand",
            state: "failed",
            input: { command: "rg needle ." },
            output: "Exit code: 1\nrg: command not found",
            errorText: "命令退出码 1",
          },
        ],
      },
    ];

    const projected = projectConversationMessages({
      messages: failed,
      viewerAgentId: "coding.engineer",
    });

    expect(projected[0]).toEqual({
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "tool-2",
          toolName: "RunCommand",
          input: { command: "rg needle ." },
        },
      ],
    });
    expect(projected[1]).toEqual({
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "tool-2",
          toolName: "RunCommand",
          output: { type: "error-text", value: "Exit code: 1\nrg: command not found" },
        },
      ],
    });
  });

  it("replays the budgeted model content instead of the raw tool output", () => {
    const message: ConversationMessage = {
      id: "run-3",
      role: "assistant",
      audience: { kind: "user" },
      text: "",
      images: [],
      status: "complete",
      parts: [
        {
          id: "tool-3",
          kind: "tool",
          toolCallId: "tool-3",
          toolName: "Grep",
          state: "completed",
          input: { pattern: "httpUrl", output_mode: "content" },
          output: { type: "content", files: [{ path: "bundle.js", lines: ["x".repeat(1_000)] }] },
          modelContent: "bundle.js:1:httpUrl",
        },
      ],
    };

    const projected = projectConversationMessages({ messages: [message] });
    const result = projected[1];

    expect(result).toEqual({
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "tool-3",
          toolName: "Grep",
          output: { type: "text", value: "bundle.js:1:httpUrl" },
        },
      ],
    });
  });

  it("bounds legacy tool output that predates modelContent", () => {
    const legacy: ConversationMessage = {
      id: "run-4",
      role: "assistant",
      audience: { kind: "user" },
      text: "",
      images: [],
      status: "complete",
      parts: [
        {
          id: "tool-4",
          kind: "tool",
          toolCallId: "tool-4",
          toolName: "Grep",
          state: "completed",
          input: { pattern: "httpUrl" },
          output: { type: "content", files: [{ path: "bundle.js", lines: ["x".repeat(200_000)] }] },
        },
      ],
    };

    const projected = projectConversationMessages({ messages: [legacy] });
    const part = projected[1];
    if (part?.role !== "tool") throw new Error("expected a tool-result message");
    const output = part.content[0]?.type === "tool-result" ? part.content[0].output : undefined;
    if (output?.type !== "text") throw new Error("expected a text tool result");
    const value = output.value;

    expect(value.length).toBeLessThan(TOOL_OUTPUT_FALLBACK_MAX_CHARS + 100);
    expect(value.endsWith("[工具输出过长，已按回退上限截断]")).toBe(true);
  });

  it("hides a handoff from unrelated Bots but keeps user-visible replies as text", () => {
    const projected = projectConversationMessages({
      messages,
      viewerAgentId: "other",
    });

    expect(projected).toEqual([
      { role: "user", content: [{ type: "text", text: "帮我整理简历" }] },
      { role: "assistant", content: "我先看一遍。" },
    ]);
  });

  it("projects the in-flight assistant message so the next step sees its tool round-trip", () => {
    const inFlight: ConversationMessage = {
      id: "assistant-2",
      role: "assistant",
      authorAgentId: "coding.engineer",
      audience: { kind: "user" },
      text: "",
      images: [],
      status: "streaming",
      parts: [
        {
          id: "tool-2",
          kind: "tool",
          toolCallId: "tool-2",
          toolName: "Skill",
          state: "completed",
          input: { name: "answra-code" },
          output: "<skill_content/>",
        },
      ],
    };

    const projected = projectConversationMessages({
      messages: [...messages.slice(0, 1), inFlight],
      activeMessageId: "assistant-2",
    });

    expect(projected).toEqual([
      { role: "user", content: [{ type: "text", text: "帮我整理简历" }] },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "tool-2",
            toolName: "Skill",
            input: { name: "answra-code" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "tool-2",
            toolName: "Skill",
            output: { type: "text", value: "<skill_content/>" },
          },
        ],
      },
    ]);
  });

  it("still skips a streaming message that is not the active one", () => {
    const active: ConversationMessage = {
      id: "assistant-2",
      role: "assistant",
      audience: { kind: "user" },
      text: "",
      images: [],
      status: "streaming",
      parts: [],
    };
    const stale: ConversationMessage = { ...active, id: "assistant-stale", text: "残留" };

    const projected = projectConversationMessages({
      messages: [...messages.slice(0, 1), stale, active],
      activeMessageId: "assistant-2",
    });

    expect(projected).toEqual([
      { role: "user", content: [{ type: "text", text: "帮我整理简历" }] },
    ]);
  });

  it("does not project an empty active message before the first step", () => {
    const active: ConversationMessage = {
      id: "assistant-2",
      role: "assistant",
      audience: { kind: "user" },
      text: "",
      images: [],
      status: "streaming",
      parts: [],
    };

    const projected = projectConversationMessages({
      messages: [...messages.slice(0, 1), active],
      activeMessageId: "assistant-2",
    });

    expect(projected).toEqual([
      { role: "user", content: [{ type: "text", text: "帮我整理简历" }] },
    ]);
  });
});
