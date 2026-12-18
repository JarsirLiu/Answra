import type {
  AgentConnectionState,
  ContextCompactionBoundary,
  ContextCompactionStatus,
  ConversationSessionSummary,
} from "@answra/shared";
import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import type {
  ConversationRetry,
  ConversationViewMessage,
} from "../src/components/chat/conversationMessage";
import { type ChatAttachment, ChatPanel } from "../src/components/panels/ChatPanel";
import type { ComposerPhase } from "../src/components/panels/composerAction";

interface ChatRenderOptions {
  attachments?: ChatAttachment[];
  connection?: AgentConnectionState;
  contextCompaction?: ContextCompactionStatus;
  compactionBoundaries?: readonly ContextCompactionBoundary[];
  composerPhase?: ComposerPhase;
  draft?: string;
  error?: string;
  retry?: ConversationRetry;
  sessions?: readonly ConversationSessionSummary[];
  onClear?: () => void;
  onNewConversation?: () => void;
}

function renderChat(messages: ConversationViewMessage[], options: ChatRenderOptions = {}): void {
  render(
    <ChatPanel
      attachments={options.attachments ?? []}
      composerPhase={options.composerPhase ?? { kind: "idle" }}
      draft={options.draft ?? ""}
      fileInputRef={createRef<HTMLInputElement>()}
      messages={messages}
      onAttachmentChange={vi.fn()}
      onAttachmentRemove={vi.fn()}
      onCancel={vi.fn()}
      onClose={vi.fn()}
      onDraftChange={vi.fn()}
      onSend={vi.fn()}
      stealth={false}
      connection={options.connection}
      contextCompaction={options.contextCompaction}
      compactionBoundaries={options.compactionBoundaries}
      error={options.error}
      retry={options.retry}
      sessions={options.sessions}
      onClear={options.onClear}
      onNewConversation={options.onNewConversation}
    />,
  );
}

describe("ChatPanel composer placeholder", () => {
  it("uses a neutral message prompt without screenshot wording", () => {
    renderChat([]);

    const input = screen.getByRole("textbox", { name: "补充问题" });
    expect(input).toHaveAttribute("placeholder", "输入消息…");
    expect(input.getAttribute("placeholder")).not.toContain("截图");
  });

  it("asks for a follow-up explanation when an attachment is pending", () => {
    renderChat([], {
      attachments: [{ id: "att-1", name: "resume.png", previewUrl: "blob:preview" }],
    });

    expect(screen.getByRole("textbox", { name: "补充问题" })).toHaveAttribute(
      "placeholder",
      "补充说明…",
    );
  });
});

describe("ChatPanel composer state", () => {
  it("counts pending attachments as sendable content", () => {
    renderChat([], {
      attachments: [{ id: "att-1", name: "resume.png", previewUrl: "blob:preview" }],
    });

    expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled();
  });

  it("keeps a single primary action while responding with a draft", () => {
    renderChat([], {
      composerPhase: { kind: "responding" },
      draft: "补充一句",
    });

    expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "停止回复" })).toHaveClass(
      "conversation-composer-stop--secondary",
    );
  });

  it("shows only a primary stop while responding without a draft", () => {
    renderChat([], { composerPhase: { kind: "responding" } });

    expect(screen.queryByRole("button", { name: "发送消息" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "停止回复" })).toHaveClass(
      "conversation-composer-stop--primary",
    );
  });
});

describe("ChatPanel streaming caret", () => {
  it("does not append a caret to a streaming message", () => {
    renderChat([{ id: "run-1", role: "assistant", text: "正在输出", status: "streaming" }]);

    expect(document.querySelector("[data-caret]")).toBeNull();
  });
});

describe("ChatPanel header controls", () => {
  it("keeps history and new-conversation available while a reply is in flight", () => {
    renderChat([{ id: "run-1", role: "assistant", text: "输出中", status: "streaming" }], {
      composerPhase: { kind: "responding" },
      sessions: [],
      onClear: vi.fn(),
      onNewConversation: vi.fn(),
    });

    expect(screen.getByRole("button", { name: "查看会话历史" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "新建对话" })).toBeEnabled();
  });
});

describe("ChatPanel model errors", () => {
  it("renders a failed turn's error with its message instead of as a tail note", () => {
    renderChat(
      [
        {
          id: "run-1",
          role: "assistant",
          text: "",
          status: "failed",
          errorText: "Cannot connect to API",
        },
      ],
      { error: "Cannot connect to API" },
    );

    expect(screen.getAllByText("Cannot connect to API")).toHaveLength(1);
  });
});

describe("ChatPanel context compaction", () => {
  it("shows automatic compaction progress without a model error", () => {
    renderChat([], {
      contextCompaction: {
        state: "started",
        trigger: "auto",
        startedAt: "2026-11-13T10:00:00.000Z",
        updatedAt: "2026-11-13T10:00:00.000Z",
      },
    });

    expect(screen.getByText("开始自动压缩上下文…")).toBeInTheDocument();
  });

  it("shows the compaction result and failure independently", () => {
    const { rerender } = render(
      <ChatPanel
        attachments={[]}
        composerPhase={{ kind: "idle" }}
        contextCompaction={{
          state: "succeeded",
          trigger: "auto",
          startedAt: "2026-11-13T10:00:00.000Z",
          updatedAt: "2026-11-13T10:00:01.000Z",
          finishedAt: "2026-11-13T10:00:01.000Z",
          summarizedMessages: 8,
        }}
        draft=""
        fileInputRef={createRef<HTMLInputElement>()}
        messages={[]}
        onAttachmentChange={vi.fn()}
        onAttachmentRemove={vi.fn()}
        onCancel={vi.fn()}
        onClose={vi.fn()}
        onDraftChange={vi.fn()}
        onSend={vi.fn()}
        stealth={false}
      />,
    );

    expect(screen.getByText("上下文压缩完成")).toBeInTheDocument();
    expect(screen.queryByText(/条消息/)).not.toBeInTheDocument();

    rerender(
      <ChatPanel
        attachments={[]}
        composerPhase={{ kind: "idle" }}
        contextCompaction={{
          state: "failed",
          trigger: "auto",
          startedAt: "2026-11-13T10:00:00.000Z",
          updatedAt: "2026-11-13T10:00:01.000Z",
          finishedAt: "2026-11-13T10:00:01.000Z",
          errorText: "摘要模型不可用",
        }}
        draft=""
        fileInputRef={createRef<HTMLInputElement>()}
        messages={[]}
        onAttachmentChange={vi.fn()}
        onAttachmentRemove={vi.fn()}
        onCancel={vi.fn()}
        onClose={vi.fn()}
        onDraftChange={vi.fn()}
        onSend={vi.fn()}
        stealth={false}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("上下文压缩失败：摘要模型不可用");
  });

  it("shows the compaction boundary metadata and expands its summary", () => {
    renderChat(
      [
        {
          id: "message-1",
          role: "user",
          text: "question",
          status: "complete",
          images: [],
        },
      ],
      {
        compactionBoundaries: [
          {
            id: "compaction-1",
            throughMessageId: "message-1",
            createdAt: "2026-11-14T10:00:00.000Z",
            summary: "## 当前目标\n继续实现压缩",
            summarizedMessages: 8,
            instructions: "保留数据库迁移决定",
          },
        ],
      },
    );

    expect(screen.getByText("上下文已压缩")).toBeInTheDocument();
    expect(screen.getByText("已摘要 8 条消息")).toBeInTheDocument();
    expect(screen.getByText("摘要重点：“保留数据库迁移决定”")).toBeInTheDocument();
    expect(screen.queryByText(/继续实现压缩/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "展开摘要" }));

    expect(screen.getByText(/继续实现压缩/)).toBeInTheDocument();
    expect(screen.queryByText("已摘要 8 条消息")).not.toBeInTheDocument();
  });
});

describe("ChatPanel header", () => {
  it("keeps only history, new conversation, and clear actions", () => {
    renderChat([], {
      sessions: [],
      onClear: vi.fn(),
      onNewConversation: vi.fn(),
    });

    expect(screen.getByRole("button", { name: "查看会话历史" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新建对话" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "清空对话历史" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "压缩上下文" })).not.toBeInTheDocument();
  });
});

describe("ChatPanel tool calls", () => {
  it("renders a compact tool row inline from message parts", () => {
    renderChat([
      {
        id: "run-1",
        role: "assistant",
        text: "",
        status: "complete",
        parts: [
          {
            id: "tool-1",
            kind: "tool",
            toolCallId: "tool-1",
            toolName: "Read",
            state: "completed",
            input: { file_path: "src/a.ts" },
            output: {
              type: "text",
              filePath: "src/a.ts",
              content: "one",
              numLines: 1,
              startLine: 1,
              totalLines: 1,
              truncated: false,
            },
          },
        ],
      },
    ]);

    expect(screen.getByText("Read")).toBeInTheDocument();
    expect(screen.getByText("a.ts")).toBeInTheDocument();
    expect(screen.queryByText("完成")).toBeNull();
    expect(screen.queryByText("one")).toBeNull();
  });

  it("shows the terminal service error instead of model retry and error notices", () => {
    renderChat([], {
      connection: {
        target: "agent-service",
        revision: 4,
        updatedAt: 1_000,
        status: "unavailable",
        attempt: 5,
        maxAttempts: 5,
        reason: "readiness-timeout",
      },
      retry: { kind: "network-error", attempt: 2, maxRetries: 5 },
      error: "模型请求失败",
    });

    expect(screen.getByText("本地 Agent 进程未运行，请重试")).toBeInTheDocument();
    expect(screen.queryByText(/正在重试 2\/5/)).toBeNull();
    expect(screen.queryByText("模型请求失败")).toBeNull();
  });

  it("shows the reconnect counter after the connection was established", () => {
    renderChat([], {
      connection: {
        target: "agent-service",
        revision: 4,
        updatedAt: 1_000,
        status: "reconnecting",
        attempt: 3,
        maxAttempts: 5,
        nextRetryAt: 2_000,
        reason: "worker-exit",
      },
    });

    expect(screen.getByText("本地 Agent 进程未运行，正在重启 3/5")).toBeInTheDocument();
  });
});
