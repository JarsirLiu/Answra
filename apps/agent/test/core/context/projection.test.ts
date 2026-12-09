import type { ConversationMessage } from "@answra/shared";
import { describe, expect, it } from "vitest";
import { projectContextView } from "../../../src/core/context/projection";
import type { ContextCompactionRecord } from "../../../src/core/transcript/contextTranscript";

function message(
  id: string,
  text: string,
  role: "user" | "assistant" = "user",
): ConversationMessage {
  return { id, role, text, images: [], status: "complete" };
}

function compaction(summary: string): ContextCompactionRecord {
  return {
    id: "compaction:1",
    seq: 1,
    createdAt: "2026-11-13T00:00:00.000Z",
    summary,
    throughSeq: 1,
    throughMessageId: "m1",
    messageCount: 3,
    trigger: "auto",
  };
}

const projectText = (messages: readonly ConversationMessage[]) =>
  messages.map((item) => ({ role: "user" as const, content: item.text }));

describe("context projection", () => {
  it("projects retained user messages before the summary and the tail", () => {
    const projected = projectContextView({
      view: {
        compaction: compaction("旧摘要正文"),
        retained: [message("m1", "原始任务")],
        tail: [message("m3", "新问题")],
      },
      project: projectText,
    });

    expect(projected).toEqual([
      { role: "user", content: "原始任务" },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "以下是之前会话的摘要。基于摘要继续，不要重复已完成的工作；尤其不要重做已完成的写文件、提交、发消息或运行命令等有副作用的操作，需要时先做只读验证，不要臆测摘要未包含的细节。\n\n旧摘要正文",
          },
        ],
      },
      { role: "user", content: "新问题" },
    ]);
  });

  it("injects the summary before the tail when there are no retained messages", () => {
    const projected = projectContextView({
      view: {
        compaction: compaction("旧摘要正文"),
        retained: [],
        tail: [message("m2", "新问题")],
      },
      project: projectText,
    });

    expect(projected).toEqual([
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "以下是之前会话的摘要。基于摘要继续，不要重复已完成的工作；尤其不要重做已完成的写文件、提交、发消息或运行命令等有副作用的操作，需要时先做只读验证，不要臆测摘要未包含的细节。\n\n旧摘要正文",
          },
        ],
      },
      { role: "user", content: "新问题" },
    ]);
  });

  it("marks omitted and truncated summary input in the projected summary", () => {
    const projected = projectContextView({
      view: {
        compaction: {
          ...compaction("旧摘要正文"),
          omittedMessages: 3,
          summaryInputTruncated: true,
        },
        retained: [],
        tail: [message("m2", "新问题")],
      },
      project: projectText,
    });
    const summary = projected[0];

    expect(JSON.stringify(summary)).toContain("更早的 3 条消息未纳入本次摘要。");
    expect(JSON.stringify(summary)).toContain("摘要输入曾因长度限制被截断。");
    expect(JSON.stringify(summary)).toContain("旧摘要正文");
  });

  it("projects all messages as the tail when there is no compaction", () => {
    const projected = projectContextView({
      view: {
        retained: [],
        tail: [message("m1", "问题一"), message("m2", "问题二")],
      },
      project: projectText,
    });

    expect(projected).toEqual([
      { role: "user", content: "问题一" },
      { role: "user", content: "问题二" },
    ]);
  });
});
