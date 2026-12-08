import { render as inkRender } from "ink";
import { describe, expect, it, vi } from "vitest";
import { App } from "../../../src/tui/app/App";
import { TuiViewStore } from "../../../src/tui/app/viewStore";
import { TuiSelectionStore } from "../../../src/tui/interaction/selectionStore";
import { CursorProbeStdin, CursorProbeStdout, nextFrame, PANEL_HANDLERS } from "../tuiTestHarness";

describe("TUI compaction", () => {
  it("shows Claude-style compaction progress and leaves a compacted boundary", async () => {
    const store = new TuiViewStore();
    const message = {
      id: "message-1",
      role: "user" as const,
      text: "question",
      images: [],
      status: "complete" as const,
    };
    store.initialize({
      conversationId: "conversation-1",
      lastSeq: 0,
      messages: [message],
      contextCompaction: {
        state: "started",
        trigger: "auto",
        startedAt: "2026-11-14T10:00:00.000Z",
        updatedAt: "2026-11-14T10:00:00.000Z",
      },
    });
    store.beginRun();
    const stdout = new CursorProbeStdout();
    const stdin = new CursorProbeStdin();
    const instance = inkRender(
      <App
        botName="coding.engineer"
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
        store={store}
        panelHandlers={PANEL_HANDLERS}
        workspaceRoot="D:\\workspace"
      />,
      {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stdin: stdin as unknown as NodeJS.ReadStream,
        interactive: true,
        alternateScreen: true,
        exitOnCtrlC: false,
        patchConsole: false,
        incrementalRendering: true,
        maxFps: 60,
      },
    );
    await nextFrame();
    await instance.waitUntilRenderFlush();
    expect(stdout.chunks.join("")).toContain("Compacting conversation");

    store.applySnapshot({
      conversationId: "conversation-1",
      lastSeq: 0,
      messages: [message],
      contextCompaction: {
        state: "succeeded",
        trigger: "auto",
        startedAt: "2026-11-14T10:00:00.000Z",
        updatedAt: "2026-11-14T10:00:01.000Z",
        finishedAt: "2026-11-14T10:00:01.000Z",
        summarizedMessages: 8,
      },
    });
    await nextFrame();
    await instance.waitUntilRenderFlush();

    const frame = stdout.chunks.join("");
    expect(frame).toContain("✻ Conversation compacted (ctrl+o for history)");
    expect(frame).not.toContain("条消息");
    instance.unmount();
    store.dispose();
  });

  it("keeps the Claude default summary hidden until Ctrl+O enters the detailed transcript", async () => {
    const store = new TuiViewStore();
    store.initialize({
      conversationId: "conversation-1",
      lastSeq: 0,
      messages: [
        {
          id: "message-1",
          role: "user",
          text: "question",
          images: [],
          status: "complete",
        },
      ],
      contextCompactionBoundaries: [
        {
          id: "compaction:2026-11-14T10:00:01.000Z:message-1",
          throughMessageId: "message-1",
          createdAt: "2026-11-14T10:00:01.000Z",
          summary: "## 当前目标\n继续实现压缩",
          summarizedMessages: 8,
          instructions: "重点保留数据库迁移决定",
        },
      ],
    });
    const stdout = new CursorProbeStdout();
    const stdin = new CursorProbeStdin();
    const instance = inkRender(
      <App
        botName="coding.engineer"
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
        store={store}
        panelHandlers={PANEL_HANDLERS}
        workspaceRoot="D:\\workspace"
      />,
      {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stdin: stdin as unknown as NodeJS.ReadStream,
        interactive: true,
        alternateScreen: true,
        exitOnCtrlC: false,
        patchConsole: false,
        incrementalRendering: true,
        maxFps: 60,
      },
    );
    await nextFrame();
    await instance.waitUntilRenderFlush();

    const collapsed = stdout.chunks.join("");
    expect(collapsed).toContain("✻ Conversation compacted (ctrl+o for history)");
    expect(collapsed).not.toContain("Conversation summarized to free up context");
    expect(collapsed).not.toContain("Summarized conversation");
    expect(collapsed).not.toContain("Summarized 8 messages up to this point");
    expect(collapsed).not.toContain("Context: “重点保留数据库迁移决定”");
    expect(collapsed).not.toContain("继续实现压缩");

    stdin.write("\u000f");
    await nextFrame();
    await instance.waitUntilRenderFlush();

    const frame = stdout.chunks.join("");
    expect(frame).toContain("Conversation summarized to free up context");
    expect(frame).toContain("继续实现压缩");
    expect(frame).toContain("Showing detailed transcript · ctrl+o to toggle");
    instance.unmount();
    store.dispose();
  });

  it("uses the default summary branch for automatic and manual compaction alike", async () => {
    const store = new TuiViewStore();
    store.initialize({
      conversationId: "conversation-1",
      lastSeq: 0,
      messages: [
        {
          id: "message-1",
          role: "user",
          text: "question",
          images: [],
          status: "complete",
        },
      ],
      contextCompactionBoundaries: [
        {
          id: "compaction:auto:message-1",
          throughMessageId: "message-1",
          createdAt: "2026-11-14T10:00:01.000Z",
          summary: "## 自动压缩摘要",
          summarizedMessages: 8,
        },
        {
          id: "compaction:manual:message-1",
          throughMessageId: "message-1",
          createdAt: "2026-11-14T10:00:02.000Z",
          summary: "## 手动压缩摘要",
          summarizedMessages: 12,
          instructions: "重点保留数据库迁移决定",
        },
      ],
    });
    const stdout = new CursorProbeStdout();
    const stdin = new CursorProbeStdin();
    const instance = inkRender(
      <App
        botName="coding.engineer"
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
        store={store}
        panelHandlers={PANEL_HANDLERS}
        workspaceRoot="D:\\workspace"
      />,
      {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stdin: stdin as unknown as NodeJS.ReadStream,
        interactive: true,
        alternateScreen: true,
        exitOnCtrlC: false,
        patchConsole: false,
        incrementalRendering: true,
        maxFps: 60,
      },
    );
    await nextFrame();
    await instance.waitUntilRenderFlush();

    const collapsed = stdout.chunks.join("");
    expect(collapsed).toContain("✻ Conversation compacted (ctrl+o for history)");
    expect(collapsed).not.toContain("Conversation summarized to free up context");
    expect(collapsed).not.toContain("Summarized conversation");
    expect(collapsed).not.toContain("Summarized 8 messages up to this point");
    expect(collapsed).not.toContain("Context: “重点保留数据库迁移决定”");
    expect(collapsed).not.toContain("## 自动压缩摘要");
    expect(collapsed).not.toContain("## 手动压缩摘要");

    stdin.write("\u000f");
    await nextFrame();
    await instance.waitUntilRenderFlush();

    const expanded = stdout.chunks.join("");
    expect(expanded).toContain("Conversation summarized to free up context");
    expect(expanded).toContain("## 自动压缩摘要");
    expect(expanded).toContain("## 手动压缩摘要");
    expect(expanded).not.toContain("Summarized conversation");
    expect(expanded).not.toContain("Context: “重点保留数据库迁移决定”");
    instance.unmount();
    store.dispose();
  });

  it("places a boundary anchored to the active assistant message before that message", async () => {
    const store = new TuiViewStore();
    store.initialize({
      conversationId: "conversation-1",
      lastSeq: 0,
      activeMessageId: "message-2",
      messages: [
        {
          id: "message-1",
          role: "user",
          text: "question",
          images: [],
          status: "complete",
        },
        {
          id: "message-2",
          role: "assistant",
          text: "我会先复核所有文档规范",
          images: [],
          status: "streaming",
        },
      ],
      contextCompactionBoundaries: [
        {
          id: "compaction:auto:message-2",
          throughMessageId: "message-2",
          anchorSide: "before",
          createdAt: "2026-11-14T10:00:01.000Z",
          summary: "## 自动压缩摘要",
          summarizedMessages: 8,
        },
      ],
    });
    const stdout = new CursorProbeStdout();
    const stdin = new CursorProbeStdin();
    const instance = inkRender(
      <App
        botName="coding.engineer"
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
        store={store}
        panelHandlers={PANEL_HANDLERS}
        workspaceRoot="D:\\workspace"
      />,
      {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stdin: stdin as unknown as NodeJS.ReadStream,
        interactive: true,
        alternateScreen: true,
        exitOnCtrlC: false,
        patchConsole: false,
        incrementalRendering: true,
        maxFps: 60,
      },
    );
    await nextFrame();
    await instance.waitUntilRenderFlush();

    const frame = stdout.chunks.join("");
    expect(frame.lastIndexOf("✻ Conversation compacted")).toBeLessThan(
      frame.lastIndexOf("我会先复核所有文档规范"),
    );
    instance.unmount();
    store.dispose();
  });

  it("keeps the Claude compaction failure visible while a run is active", async () => {
    const store = new TuiViewStore();
    store.initialize({
      conversationId: "conversation-1",
      lastSeq: 0,
      messages: [
        {
          id: "message-1",
          role: "user",
          text: "question",
          images: [],
          status: "complete",
        },
      ],
      contextCompaction: {
        state: "failed",
        trigger: "auto",
        startedAt: "2026-11-14T10:00:00.000Z",
        updatedAt: "2026-11-14T10:00:01.000Z",
        finishedAt: "2026-11-14T10:00:01.000Z",
        errorText: "provider unavailable",
      },
    });
    store.beginRun();
    const stdout = new CursorProbeStdout();
    const stdin = new CursorProbeStdin();
    const selectionStore = new TuiSelectionStore();
    const instance = inkRender(
      <App
        botName="coding.engineer"
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
        selectionStore={selectionStore}
        store={store}
        panelHandlers={PANEL_HANDLERS}
        workspaceRoot="D:\\workspace"
      />,
      {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stdin: stdin as unknown as NodeJS.ReadStream,
        interactive: true,
        alternateScreen: true,
        exitOnCtrlC: false,
        patchConsole: false,
        incrementalRendering: true,
        maxFps: 60,
      },
    );
    await nextFrame();
    await instance.waitUntilRenderFlush();

    const frame = stdout.chunks.join("");
    expect(frame).toContain("Error compacting conversation");
    expect(frame).toContain("provider unavailable");
    expect(frame).toContain("esc to interrupt");

    // 失败原因在 transcript 选中区里，Ctrl+Shift+A / 复制能拿到原始报错。
    selectionStore.commitFrame();
    selectionStore.selectAll();
    expect(selectionStore.getSelectedText()).toContain("provider unavailable");

    instance.unmount();
    store.dispose();
  });

  it("keeps the compaction failure visible after the run ends", async () => {
    const store = new TuiViewStore();
    store.initialize({
      conversationId: "conversation-1",
      lastSeq: 0,
      messages: [
        {
          id: "message-1",
          role: "user",
          text: "question",
          images: [],
          status: "complete",
        },
      ],
      contextCompaction: {
        state: "failed",
        trigger: "auto",
        startedAt: "2026-11-14T10:00:00.000Z",
        updatedAt: "2026-11-14T10:00:01.000Z",
        finishedAt: "2026-11-14T10:00:01.000Z",
        errorText: "prompt has 1244745 tokens",
      },
    });
    const stdout = new CursorProbeStdout();
    const stdin = new CursorProbeStdin();
    const instance = inkRender(
      <App
        botName="coding.engineer"
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
        store={store}
        panelHandlers={PANEL_HANDLERS}
        workspaceRoot="D:\\workspace"
      />,
      {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stdin: stdin as unknown as NodeJS.ReadStream,
        interactive: true,
        alternateScreen: true,
        exitOnCtrlC: false,
        patchConsole: false,
        incrementalRendering: true,
        maxFps: 60,
      },
    );
    await nextFrame();
    await instance.waitUntilRenderFlush();

    expect(stdout.chunks.join("")).toContain("prompt has 1244745 tokens");
    instance.unmount();
    store.dispose();
  });

  it("falls back to the generic label when the failure has no provider text", async () => {
    const store = new TuiViewStore();
    store.initialize({
      conversationId: "conversation-1",
      lastSeq: 0,
      messages: [
        {
          id: "message-1",
          role: "user",
          text: "question",
          images: [],
          status: "complete",
        },
      ],
      contextCompaction: {
        state: "failed",
        trigger: "auto",
        startedAt: "2026-11-14T10:00:00.000Z",
        updatedAt: "2026-11-14T10:00:01.000Z",
        finishedAt: "2026-11-14T10:00:01.000Z",
      },
    });
    const stdout = new CursorProbeStdout();
    const stdin = new CursorProbeStdin();
    const instance = inkRender(
      <App
        botName="coding.engineer"
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
        store={store}
        panelHandlers={PANEL_HANDLERS}
        workspaceRoot="D:\\workspace"
      />,
      {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stdin: stdin as unknown as NodeJS.ReadStream,
        interactive: true,
        alternateScreen: true,
        exitOnCtrlC: false,
        patchConsole: false,
        incrementalRendering: true,
        maxFps: 60,
      },
    );
    await nextFrame();
    await instance.waitUntilRenderFlush();

    expect(stdout.chunks.join("")).toContain("Error compacting conversation");
    instance.unmount();
    store.dispose();
  });

  it("shows context usage in the status line and the latest tool cleanup", async () => {
    const store = new TuiViewStore();
    store.initialize({
      conversationId: "conversation-1",
      lastSeq: 0,
      messages: [
        {
          id: "message-1",
          role: "user",
          text: "question",
          images: [],
          status: "complete",
        },
      ],
      contextUsage: {
        contextWindow: 256_000,
        usedTokens: 45_000,
        source: "provider",
        updatedAt: "2026-11-14T10:00:00.000Z",
      },
      contextPruning: {
        trigger: "auto",
        prunedCount: 2,
        savedTokens: 30_000,
        updatedAt: "2026-11-14T10:00:00.000Z",
      },
    });
    const stdout = new CursorProbeStdout();
    const stdin = new CursorProbeStdin();
    const instance = inkRender(
      <App
        botName="coding.engineer"
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
        store={store}
        panelHandlers={PANEL_HANDLERS}
        workspaceRoot="D:\\workspace"
      />,
      {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stdin: stdin as unknown as NodeJS.ReadStream,
        interactive: true,
        alternateScreen: true,
        exitOnCtrlC: false,
        patchConsole: false,
        incrementalRendering: true,
        maxFps: 60,
      },
    );
    await nextFrame();
    await instance.waitUntilRenderFlush();

    const frame = stdout.chunks.join("");
    expect(frame).toContain("ctx 45k/256k");
    expect(frame).toContain("30k token");
    instance.unmount();
    store.dispose();
  });
});
