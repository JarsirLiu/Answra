import type { ConversationSnapshot } from "@answra/shared";
import { ActiveChatConversationId, AGENT_SERVICE_DISCONNECTED_CODE } from "@answra/shared";
import type { SessionFrame, SessionItem } from "@answra/shared/schema";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FloatingBarApp } from "../src/app/FloatingBarApp";
import {
  conversationState,
  createConversationBridge,
  publishLiveFrame,
  publishSessionFrame,
  resetFloatingBarTestState,
  testItemFrame,
  testLiveFrame,
} from "./support/floatingBarHarness";

describe("floating bar conversation", () => {
  beforeEach(resetFloatingBarTestState);

  it("sends general chat on its independent conversation and keeps it when the panel closes", async () => {
    const bridge = createConversationBridge();
    render(<FloatingBarApp bridge={bridge} />);

    fireEvent.click(screen.getByRole("button", { name: "打开对话" }));
    const input = screen.getByRole("textbox", { name: "补充问题" });
    fireEvent.change(input, { target: { value: "我叫小明" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
    await waitFor(() =>
      expect(bridge.sendConversationMessage).toHaveBeenCalledWith({
        operation: "chat.send",
        conversationId: ActiveChatConversationId,
        request: { text: "我叫小明", images: [] },
      }),
    );

    act(() =>
      conversationState.emit?.({
        runId: "run-1",
        chunk: { type: "start", messageId: "run-1" },
      }),
    );
    act(() =>
      conversationState.emit?.({
        runId: "run-1",
        chunk: { type: "text-start", id: "segment-1" },
      }),
    );
    act(() =>
      conversationState.emit?.({
        runId: "run-1",
        chunk: { type: "text-delta", id: "segment-1", delta: "你好，小明。" },
      }),
    );
    act(() => conversationState.emit?.({ runId: "run-1", chunk: { type: "finish" } }));
    await waitFor(() => expect(screen.getByText("你好，小明。")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "收起面板" }));
    expect(screen.queryByRole("heading", { name: "AI 对话" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "打开对话" }));
    expect(await screen.findByText("我叫小明")).toBeInTheDocument();
    expect(await screen.findByText("你好，小明。")).toBeInTheDocument();
  });

  it("starts the composer at one row", () => {
    render(<FloatingBarApp bridge={createConversationBridge()} />);

    fireEvent.click(screen.getByRole("button", { name: "打开对话" }));
    const input = screen.getByRole("textbox", { name: "补充问题" });

    // 默认单行，不预占三行高度；随内容增高与三行封顶由 CSS `field-sizing`
    // 与行高上限在真实排版中完成，jsdom 没有布局，只能锁住初始行数。
    expect(input).toHaveAttribute("rows", "1");
  });

  it("clears the failed-round error when the chat conversation is cleared", async () => {
    const bridge = createConversationBridge();
    render(<FloatingBarApp bridge={bridge} />);

    fireEvent.click(screen.getByRole("button", { name: "打开对话" }));
    const input = screen.getByRole("textbox", { name: "补充问题" });
    fireEvent.change(input, { target: { value: "这轮会失败" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
    await waitFor(() => expect(bridge.sendConversationMessage).toHaveBeenCalled());

    act(() =>
      conversationState.emit?.({
        runId: "run-1",
        chunk: { type: "error", errorText: "模型流未提供终态" },
      }),
    );
    act(() => conversationState.emit?.({ runId: "run-1", chunk: { type: "finish" } }));

    const stream = screen.getByRole("log", { name: "对话消息" });
    expect(await within(stream).findByRole("alert")).toHaveTextContent("模型流未提供终态");

    const clear = screen.getByRole("button", { name: "清空对话历史" });
    await waitFor(() => expect(clear).toBeEnabled());
    fireEvent.click(clear);

    await waitFor(() =>
      expect(bridge.clearConversationMessages).toHaveBeenCalledWith(ActiveChatConversationId),
    );
    await waitFor(() =>
      expect(within(stream).queryByText("模型流未提供终态")).not.toBeInTheDocument(),
    );
  });

  it("keeps the draft visible and editable while chat send is pending, then renders the returned snapshot", async () => {
    const bridge = createConversationBridge();
    const earlyFrames: SessionFrame[] = [];
    bridge.readSessionFrames.mockImplementation(async (_id, afterSeq) =>
      earlyFrames.filter((frame) => frame.seq > afterSeq),
    );
    let acceptSend: (value: {
      queueId: string;
      status: "started";
      position: 0;
      turnId: string;
      snapshot: ConversationSnapshot;
    }) => void = () => {
      throw new Error("send response was not initialized");
    };
    bridge.sendConversationMessage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          acceptSend = resolve;
        }),
    );
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开对话" }));
    const input = screen.getByRole("textbox", { name: "补充问题" });
    fireEvent.change(input, { target: { value: "这条消息不能消失" } });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));

    expect(screen.getByRole("log", { name: "对话消息" })).toHaveClass("conversation--chat");
    expect(input).toHaveValue("这条消息不能消失");
    expect(input).toBeEnabled();
    expect(screen.queryByRole("button", { name: "发送消息" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "停止回复" })).toHaveClass(
      "conversation-composer-stop--primary",
    );
    await waitFor(() => expect(bridge.sendConversationMessage).toHaveBeenCalled());

    const publishEarlyFrame = (seq: number, item: Omit<SessionItem, "seq">) => {
      const frame = testItemFrame(seq, item, {
        sessionId: ActiveChatConversationId,
        turnId: "turn-1",
        messageId: "run-delayed",
      });
      earlyFrames.push(frame);
      act(() => publishSessionFrame(frame));
    };
    publishEarlyFrame(1, {
      itemId: "text-1",
      status: "complete",
      createdAt: "2026-11-07T00:00:00.000Z",
      turnId: "turn-1",
      messageId: "run-delayed",
      payload: { kind: "text", text: "模型已经开始回复" },
    });
    act(() =>
      publishLiveFrame(
        testLiveFrame(
          { type: "text-delta", partId: "text-2", delta: "模型已经开始回复" },
          "run-delayed",
          ActiveChatConversationId,
        ),
      ),
    );
    publishEarlyFrame(2, {
      itemId: "turn-1:end",
      status: "complete",
      createdAt: "2026-11-07T00:00:01.000Z",
      turnId: "turn-1",
      payload: { kind: "turn-end", stepCount: 1, toolCalls: 0 },
    });

    await act(async () => {
      acceptSend({
        queueId: "turn-1",
        status: "started",
        position: 0,
        turnId: "turn-1",
        snapshot: {
          conversationId: ActiveChatConversationId,
          lastSeq: 2,
          activeTurnId: "turn-1",
          activeMessageId: "run-delayed",
          messages: [
            {
              id: "user-delayed",
              role: "user",
              text: "这条消息不能消失",
              images: [],
              status: "complete",
            },
            {
              id: "run-delayed",
              role: "assistant",
              text: "模型已经开始回复",
              images: [],
              status: "complete",
            },
          ],
        },
      });
    });

    expect(await screen.findByText("这条消息不能消失")).toBeInTheDocument();
    expect(await screen.findByText("模型已经开始回复")).toBeInTheDocument();
    expect(input).toHaveValue("");
  });

  it("keeps a new draft typed while a chat submission is pending", async () => {
    const bridge = createConversationBridge();
    let acceptSend: (value: {
      queueId: string;
      status: "started";
      position: 0;
      turnId: string;
      snapshot: ConversationSnapshot;
    }) => void = () => {
      throw new Error("send response was not initialized");
    };
    bridge.sendConversationMessage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          acceptSend = resolve;
        }),
    );
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开对话" }));
    const input = screen.getByRole("textbox", { name: "补充问题" });
    fireEvent.change(input, { target: { value: "第一条" } });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(bridge.sendConversationMessage).toHaveBeenCalledTimes(1));

    fireEvent.change(input, { target: { value: "下一条草稿" } });
    expect(screen.queryByRole("button", { name: "发送消息" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "停止回复" })).toHaveClass(
      "conversation-composer-stop--primary",
    );

    await act(async () => {
      acceptSend({
        queueId: "turn-1",
        status: "started",
        position: 0,
        turnId: "turn-1",
        snapshot: {
          conversationId: ActiveChatConversationId,
          lastSeq: 1,
          activeTurnId: "turn-1",
          activeMessageId: "run-1",
          messages: [
            {
              id: "user-1",
              role: "user",
              text: "第一条",
              images: [],
              status: "complete",
            },
            {
              id: "run-1",
              role: "assistant",
              text: "",
              images: [],
              status: "streaming",
            },
          ],
        },
      });
    });

    expect(await screen.findByText("第一条")).toBeInTheDocument();
    expect(input).toHaveValue("下一条草稿");
    expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "停止回复" })).toHaveClass(
      "conversation-composer-stop--secondary",
    );
  });

  it("submits at most once while a chat send is pending", async () => {
    const bridge = createConversationBridge();
    let acceptSend: (value: {
      queueId: string;
      status: "started";
      position: 0;
      turnId: string;
      snapshot: ConversationSnapshot;
    }) => void = () => {
      throw new Error("send response was not initialized");
    };
    bridge.sendConversationMessage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          acceptSend = resolve;
        }),
    );
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开对话" }));
    const input = screen.getByRole("textbox", { name: "补充问题" });
    fireEvent.change(input, { target: { value: "只发一次" } });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(bridge.sendConversationMessage).toHaveBeenCalledTimes(1));

    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(bridge.sendConversationMessage).toHaveBeenCalledTimes(1);

    await act(async () => {
      acceptSend({
        queueId: "turn-1",
        status: "started",
        position: 0,
        turnId: "turn-1",
        snapshot: {
          conversationId: ActiveChatConversationId,
          lastSeq: 1,
          activeTurnId: "turn-1",
          activeMessageId: "run-1",
          messages: [
            {
              id: "user-1",
              role: "user",
              text: "只发一次",
              images: [],
              status: "complete",
            },
            {
              id: "run-1",
              role: "assistant",
              text: "",
              images: [],
              status: "streaming",
            },
          ],
        },
      });
    });
    expect(await screen.findByText("只发一次")).toBeInTheDocument();
  });

  it("shows a primary stop from an active turn before an assistant message exists", async () => {
    const bridge = createConversationBridge();
    bridge.sendConversationMessage.mockImplementationOnce(async () => ({
      queueId: "turn-bare",
      status: "started" as const,
      position: 0 as const,
      turnId: "turn-bare",
      snapshot: {
        conversationId: ActiveChatConversationId,
        lastSeq: 1,
        activeTurnId: "turn-bare",
        messages: [
          {
            id: "user-bare",
            role: "user",
            text: "先想着",
            images: [],
            status: "complete",
          },
        ],
      },
    }));
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开对话" }));
    const input = screen.getByRole("textbox", { name: "补充问题" });
    fireEvent.change(input, { target: { value: "先想着" } });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));

    const stop = await screen.findByRole("button", { name: "停止回复" });
    expect(stop).toHaveClass("conversation-composer-stop--primary");
    expect(screen.queryByRole("button", { name: "发送消息" })).not.toBeInTheDocument();

    fireEvent.click(stop);
    expect(bridge.cancelTurn).toHaveBeenCalledWith(ActiveChatConversationId, "turn-bare");
  });

  it("cancels a late accepted turn after stopping a pending chat submission", async () => {
    const bridge = createConversationBridge();
    let acceptSend: (value: {
      queueId: string;
      status: "started";
      position: 0;
      turnId: string;
      snapshot: ConversationSnapshot;
    }) => void = () => {
      throw new Error("send response was not initialized");
    };
    bridge.sendConversationMessage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          acceptSend = resolve;
        }),
    );
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开对话" }));
    const input = screen.getByRole("textbox", { name: "补充问题" });
    fireEvent.change(input, { target: { value: "迟到消息" } });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(bridge.sendConversationMessage).toHaveBeenCalledTimes(1));

    const stop = screen.getByRole("button", { name: "停止回复" });
    expect(stop).toHaveClass("conversation-composer-stop--primary");
    fireEvent.click(stop);

    await act(async () => {
      acceptSend({
        queueId: "turn-late",
        status: "started",
        position: 0,
        turnId: "turn-late",
        snapshot: {
          conversationId: ActiveChatConversationId,
          lastSeq: 1,
          activeTurnId: "turn-late",
          activeMessageId: "run-late",
          messages: [
            {
              id: "user-late",
              role: "user",
              text: "迟到消息",
              images: [],
              status: "complete",
            },
            {
              id: "run-late",
              role: "assistant",
              text: "不应出现",
              images: [],
              status: "streaming",
            },
          ],
        },
      });
    });

    await waitFor(() =>
      expect(bridge.cancelTurn).toHaveBeenCalledWith(ActiveChatConversationId, "turn-late"),
    );
    const stream = screen.getByRole("log", { name: "对话消息" });
    expect(within(stream).queryByText("迟到消息")).not.toBeInTheDocument();
    expect(within(stream).queryByText("不应出现")).not.toBeInTheDocument();
    expect(input).toHaveValue("迟到消息");
    await waitFor(() => expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled());
  });

  it("shows the run icon after Agent acceptance and replaces it with the thinking event", async () => {
    const bridge = createConversationBridge();
    let acceptSend: (value: {
      queueId: string;
      status: "started";
      position: 0;
      turnId: string;
      snapshot: ConversationSnapshot;
    }) => void = () => {
      throw new Error("send response was not initialized");
    };
    bridge.sendConversationMessage.mockImplementationOnce(
      () => new Promise((resolve) => (acceptSend = resolve)),
    );
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开对话" }));
    fireEvent.change(screen.getByRole("textbox", { name: "补充问题" }), {
      target: { value: "你好" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(bridge.sendConversationMessage).toHaveBeenCalled());

    expect(screen.queryByRole("status", { name: "回复运行中" })).not.toBeInTheDocument();
    await act(async () => {
      acceptSend({
        queueId: "turn-1",
        status: "started",
        position: 0,
        turnId: "turn-1",
        snapshot: {
          conversationId: ActiveChatConversationId,
          lastSeq: 1,
          activeTurnId: "turn-1",
          activeMessageId: "run-accepted",
          messages: [
            {
              id: "user-accepted",
              role: "user",
              text: "你好",
              images: [],
              status: "complete",
            },
            {
              id: "run-accepted",
              role: "assistant",
              text: "",
              images: [],
              status: "streaming",
            },
          ],
        },
      });
    });

    expect(await screen.findByRole("status", { name: "回复运行中" })).toBeInTheDocument();
    act(() =>
      publishLiveFrame(
        testLiveFrame(
          { type: "reasoning-delta", partId: "reasoning-1", delta: "先分析" },
          "run-accepted",
          ActiveChatConversationId,
        ),
      ),
    );
    expect(await screen.findByText("思考中…")).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "回复运行中" })).not.toBeInTheDocument();

    act(() =>
      publishSessionFrame(
        testItemFrame(
          2,
          {
            itemId: "turn-1:end",
            status: "complete",
            createdAt: "2026-11-07T00:00:01.000Z",
            turnId: "turn-1",
            payload: { kind: "turn-end", stepCount: 1, toolCalls: 0 },
          },
          { sessionId: ActiveChatConversationId, turnId: "turn-1", messageId: "run-accepted" },
        ),
      ),
    );
  });

  it("prompts sign-in inside the conversation when the main process rejects a chat send", async () => {
    const bridge = {
      ...createConversationBridge(),
      getAuthStatus: vi
        .fn()
        .mockResolvedValue({ signedIn: false, plan: null, capabilities: [], cloudBaseUrl: null }),
      onAuthStatus: vi.fn(() => () => undefined),
      loginAccount: vi.fn().mockResolvedValue({ opened: true }),
      sendConversationMessage: vi
        .fn()
        .mockRejectedValue(new Error("auth-required: 请先登录后再使用（设置 → 账户）")),
    };
    render(<FloatingBarApp bridge={bridge} />);

    fireEvent.click(screen.getByRole("button", { name: "打开对话" }));
    const input = screen.getByRole("textbox", { name: "补充问题" });
    fireEvent.change(input, { target: { value: "你好" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: false });

    // 只看失败码：提示统一，且不把 IPC 包装后的原始文案展示给用户。
    const stream = screen.getByRole("log", { name: "对话消息" });
    expect(await within(stream).findByRole("alert")).toHaveTextContent(
      "请先登录后再使用（设置 → 账户）",
    );
    // 失败留在对话正文里：不另弹浮层横条，也不自动把用户切到设置面板。
    expect(screen.queryByRole("button", { name: "登录" })).not.toBeInTheDocument();
    // 草稿保留，登录后可原样重发。
    expect(screen.getByRole("textbox", { name: "补充问题" })).toHaveValue("你好");
    // 登录入口就在提示里，点了才去拉起授权页（失败本身不自动开浏览器）。
    fireEvent.click(within(stream).getByRole("button", { name: "去登录" }));
    await waitFor(() => expect(bridge.loginAccount).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button", { name: "登录" })).not.toBeInTheDocument();
    // 本地来源不可用时不给死路入口（full 包 / 桥未声明该能力）。
    expect(within(stream).queryByRole("button", { name: "配置本地模型" })).not.toBeInTheDocument();
  });

  it("offers local model configuration alongside sign-in when the source is available", async () => {
    const bridge = {
      ...createConversationBridge(),
      getAuthStatus: vi
        .fn()
        .mockResolvedValue({ signedIn: false, plan: null, capabilities: [], cloudBaseUrl: null }),
      onAuthStatus: vi.fn(() => () => undefined),
      loginAccount: vi.fn().mockResolvedValue({ opened: true }),
      getModelSettings: vi.fn().mockResolvedValue({
        source: "cloud",
        localAvailable: true,
        providerId: "custom",
        baseUrl: "",
        model: "",
        answerModel: "",
        configured: false,
      }),
      sendConversationMessage: vi
        .fn()
        .mockRejectedValue(new Error("auth-required: 请先登录后再使用（设置 → 账户）")),
    };
    render(<FloatingBarApp bridge={bridge} />);

    fireEvent.click(screen.getByRole("button", { name: "打开对话" }));
    const input = screen.getByRole("textbox", { name: "补充问题" });
    fireEvent.change(input, { target: { value: "你好" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: false });

    const stream = screen.getByRole("log", { name: "对话消息" });
    const alert = await within(stream).findByRole("alert");
    // 两条路同时可见，用户自己选。
    expect(within(alert).getByRole("button", { name: "去登录" })).toBeInTheDocument();
    fireEvent.click(within(alert).getByRole("button", { name: "配置本地模型" }));

    // 真实动作：不是文案跳转，而是打开设置面板的模型分组。
    expect(await screen.findByRole("checkbox", { name: /跟随背景色/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "模型" })).toBeInTheDocument();
  });

  it("queues a follow-up while streaming and settles the pending bubble on transcript", async () => {
    const bridge = createConversationBridge();
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开对话" }));
    const input = screen.getByRole("textbox", { name: "补充问题" });

    fireEvent.change(input, { target: { value: "第一条" } });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(bridge.sendConversationMessage).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("status", { name: "回复运行中" })).toBeInTheDocument();

    bridge.sendConversationMessage.mockImplementationOnce(async () => ({
      status: "steered" as const,
      turnId: "turn-1",
      messageId: "user-second",
      position: 0 as const,
    }));
    fireEvent.change(input, { target: { value: "第二条" } });
    expect(screen.getByRole("button", { name: "停止回复" })).toHaveClass(
      "conversation-composer-stop--secondary",
    );
    const sendButton = screen.getByRole("button", { name: "发送消息" });
    expect(sendButton).toBeEnabled();
    fireEvent.click(sendButton);

    await waitFor(() => expect(bridge.sendConversationMessage).toHaveBeenCalledTimes(2));
    expect(bridge.sendConversationMessage).toHaveBeenLastCalledWith({
      operation: "chat.send",
      conversationId: ActiveChatConversationId,
      request: { text: "第二条", images: [] },
    });
    await waitFor(() => expect(input).toHaveValue(""));
    expect(await screen.findByText("第二条")).toBeInTheDocument();

    act(() =>
      publishSessionFrame(
        testItemFrame(
          2,
          {
            itemId: "user-second",
            status: "complete",
            createdAt: "2026-11-07T00:00:01.000Z",
            turnId: "turn-1",
            payload: { kind: "user", text: "第二条", images: [] },
          },
          { sessionId: ActiveChatConversationId, turnId: "turn-1" },
        ),
      ),
    );

    await waitFor(() => expect(screen.getAllByText("第二条")).toHaveLength(1));
  });

  it("shows a service error when a chat send fails because the worker disconnected", async () => {
    const bridge = {
      ...createConversationBridge(),
      sendConversationMessage: vi
        .fn()
        .mockRejectedValue(new Error(`${AGENT_SERVICE_DISCONNECTED_CODE}: worker is not running`)),
    };
    render(<FloatingBarApp bridge={bridge} />);

    fireEvent.click(screen.getByRole("button", { name: "打开对话" }));
    const input = screen.getByRole("textbox", { name: "补充问题" });
    fireEvent.change(input, { target: { value: "你好" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: false });

    const stream = screen.getByRole("log", { name: "对话消息" });
    expect(await within(stream).findByRole("alert")).toHaveTextContent(
      "本地 Agent 进程未运行，请重试",
    );
    expect(screen.queryByRole("button", { name: "去登录" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "补充问题" })).toHaveValue("你好");
    expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled();
  });
});
