/** ConversationStore 的跨 adapter 行为规格；不验证具体数据库实现细节。 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryConversationStore } from "../../../src/core/transcript/memoryStore";
import { SqliteConversationStore } from "../../../src/core/transcript/persistence/sqlite/sqliteConversationStore";
import type { ConversationStore } from "../../../src/core/transcript/store";

interface Harness {
  store: ConversationStore;
  close(): Promise<void>;
}

const roots: string[] = [];
const harnesses: ReadonlyArray<{ name: string; open: () => Promise<Harness> }> = [
  {
    name: "memory",
    async open() {
      return { store: new MemoryConversationStore(), close: async () => {} };
    },
  },
  {
    name: "sqlite",
    async open() {
      const root = await mkdtemp(path.join(os.tmpdir(), "answra-conversation-contract-"));
      roots.push(root);
      const store = new SqliteConversationStore(root);
      return { store, close: () => store.close() };
    },
  },
];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe.each(harnesses)("$name ConversationStore contract", ({ open }) => {
  it("preserves session scope and metadata through create and load", async () => {
    const harness = await open();
    try {
      await harness.store.create("contract-session", undefined, {
        scope: "conversation",
        title: "Contract session",
      });

      expect(await harness.store.scopeOf("contract-session")).toBe("conversation");
      expect(await harness.store.exists("contract-session")).toBe(true);
      expect(await harness.store.exists("missing-session")).toBe(false);
      await expect(harness.store.load("contract-session")).resolves.toMatchObject({
        conversationId: "contract-session",
        messages: [],
      });
    } finally {
      await harness.close();
    }
  });

  it("projects and settles an assistant turn with the same message semantics", async () => {
    const harness = await open();
    try {
      await harness.store.create("contract-turn", undefined, { scope: "conversation" });
      await harness.store.beginSessionTurn("contract-turn", {
        turnId: "turn-1",
        messageId: "assistant-1",
        authorAgentId: "general",
        userMessage: userMessage("user-1", "Question"),
      });
      await harness.store.applySessionStreamEvent("contract-turn", "assistant-1", {
        type: "text-delta",
        partId: "text-1",
        delta: "Answer",
      });
      await harness.store.applySessionStreamEvent("contract-turn", "assistant-1", {
        type: "text-end",
        partId: "text-1",
      });
      await harness.store.finishSessionAssistant("contract-turn", "assistant-1", "completed");
      await harness.store.finishSessionTurn("contract-turn", "turn-1");

      await expect(harness.store.load("contract-turn")).resolves.toMatchObject({
        activeTurnId: undefined,
        activeMessageId: undefined,
        messages: [
          { id: "user-1", role: "user", text: "Question" },
          {
            id: "assistant-1",
            role: "assistant",
            text: "Answer",
            status: "complete",
            authorAgentId: "general",
          },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("keeps an active turn on clear and clears it after settlement", async () => {
    const harness = await open();
    try {
      await harness.store.create("contract-clear", undefined, { scope: "conversation" });
      await harness.store.beginSessionTurn("contract-clear", {
        turnId: "turn-1",
        messageId: "assistant-1",
        authorAgentId: "general",
        userMessage: userMessage("user-1", "Question"),
      });

      await harness.store.clear("contract-clear");
      expect((await harness.store.load("contract-clear")).messages).toHaveLength(2);

      await harness.store.finishSessionAssistant("contract-clear", "assistant-1", "aborted");
      await harness.store.finishSessionTurn("contract-clear", "turn-1");
      await harness.store.clear("contract-clear");

      await expect(harness.store.load("contract-clear")).resolves.toMatchObject({ messages: [] });
      // 清空 ≠ 删除：两个 adapter 都必须保留会话身份，后续发送才能复用。
      expect(await harness.store.exists("contract-clear")).toBe(true);
      expect(await harness.store.scopeOf("contract-clear")).toBe("conversation");
    } finally {
      await harness.close();
    }
  });

  it("reuses a cleared session without recreating its identity", async () => {
    const harness = await open();
    try {
      await harness.store.create("contract-reuse", undefined, { scope: "conversation" });
      await harness.store.clear("contract-reuse");
      expect(await harness.store.exists("contract-reuse")).toBe(true);

      await harness.store.appendUserMessage("contract-reuse", userMessage("user-1", "After clear"));
      await expect(harness.store.load("contract-reuse")).resolves.toMatchObject({
        messages: [{ id: "user-1", role: "user", text: "After clear" }],
      });
    } finally {
      await harness.close();
    }
  });
});

function userMessage(id: string, text: string) {
  return { id, role: "user" as const, text, images: [], status: "complete" as const };
}
