import { beforeEach, describe, expect, it, vi } from "vitest";

const shared = vi.hoisted(() => ({
  handlers: {} as Record<string, (...args: unknown[]) => unknown>,
  mainWindow: { webContents: { id: "main" } },
}));

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, listener: (...args: unknown[]) => unknown) => {
      shared.handlers[channel] = listener;
    },
  },
}));

vi.mock("../src/main/window", () => ({
  getWindow: () => shared.mainWindow,
  isWindowFromSender: (
    window: { webContents: { id: string } },
    event: { sender: { id: string } },
  ) => window.webContents.id === event.sender.id,
}));

import { ConversationChannels, type ConversationSessionSummary } from "@answra/shared";
import type { AgentService } from "../src/main/agent/agentService";
import { registerConversationSessionIpc } from "../src/main/conversation/sessionIpc";

const sender = { sender: { id: "main" } };
const foreignSender = { sender: { id: "other" } };

function summary(conversationId: string): ConversationSessionSummary {
  return {
    conversationId,
    scope: "conversation",
    title: conversationId,
    messageCount: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

function handler(channel: string): (...args: unknown[]) => unknown {
  const registered = shared.handlers[channel];
  if (!registered) throw new Error(`未注册 IPC handler: ${channel}`);
  return registered;
}

function register(service: Record<string, unknown>): void {
  registerConversationSessionIpc(service as unknown as AgentService);
}

beforeEach(() => {
  shared.handlers = {};
});

describe("conversation session IPC", () => {
  it("forces the conversation scope when listing history", async () => {
    const listConversationSessions = vi.fn(async () => ({ items: [summary("chat-1")] }));
    register({ listConversationSessions });
    const list = handler(ConversationChannels.ListSessions);

    await expect(list(sender, { cursor: "cursor-1", limit: 20 })).resolves.toMatchObject({
      items: [{ conversationId: "chat-1" }],
    });
    expect(listConversationSessions).toHaveBeenLastCalledWith({
      scope: "conversation",
      cursor: "cursor-1",
      limit: 20,
    });

    await list(sender, undefined);
    expect(listConversationSessions).toHaveBeenLastCalledWith({ scope: "conversation" });
  });

  it("rejects history requests from another scope or sender", async () => {
    const listConversationSessions = vi.fn(async () => ({ items: [] }));
    register({ listConversationSessions });
    const list = handler(ConversationChannels.ListSessions);

    // 桌面本地会话历史只允许 conversation：传 interview/coding 不能被当作合法过滤条件。
    expect(() => list(sender, { scope: "interview" })).toThrow("会话 scope 无效");
    expect(() => list(sender, { scope: "coding" })).toThrow("会话 scope 无效");
    expect(() => list(foreignSender, {})).toThrow("非法调用");
    expect(() => list(sender, { cursor: 42 as unknown as string })).toThrow("会话游标无效");
    expect(() => list(sender, { limit: 0 })).toThrow("会话分页大小无效");
    expect(listConversationSessions).not.toHaveBeenCalled();
  });

  it("deletes only sessions that belong to the conversation scope", async () => {
    const listConversationSessions = vi.fn(async () => ({ items: [summary("chat-1")] }));
    const deleteConversationSession = vi.fn(async () => undefined);
    register({ listConversationSessions, deleteConversationSession });
    const remove = handler(ConversationChannels.DeleteSession);

    await remove(sender, { conversationId: "chat-1" });
    expect(deleteConversationSession).toHaveBeenCalledWith("chat-1");

    // 面试会话不在 conversation 列表里：即使 ID 合法也必须拒绝，不能落到通用删除。
    await expect(remove(sender, { conversationId: "iv-rehearsal-1" })).rejects.toThrow(
      "会话不存在或不属于当前 scope",
    );
    await expect(remove(sender, { conversationId: "../escape" })).rejects.toThrow("会话请求无效");
    await expect(remove(foreignSender, { conversationId: "chat-1" })).rejects.toThrow("非法调用");
    expect(deleteConversationSession).toHaveBeenCalledTimes(1);
  });

  it("walks history pages before deleting a session outside the first page", async () => {
    const listConversationSessions = vi
      .fn()
      .mockResolvedValueOnce({ items: [], nextCursor: "cursor-2" })
      .mockResolvedValueOnce({ items: [summary("chat-deep")] });
    const deleteConversationSession = vi.fn(async () => undefined);
    register({ listConversationSessions, deleteConversationSession });
    const remove = handler(ConversationChannels.DeleteSession);

    await remove(sender, { conversationId: "chat-deep" });

    expect(listConversationSessions).toHaveBeenNthCalledWith(1, {
      scope: "conversation",
      limit: 200,
    });
    expect(listConversationSessions).toHaveBeenNthCalledWith(2, {
      scope: "conversation",
      limit: 200,
      cursor: "cursor-2",
    });
    expect(deleteConversationSession).toHaveBeenCalledWith("chat-deep");
  });
});
