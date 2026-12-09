/**
 * `ContextTranscript` 的存储无关行为：压缩边界、尾段切分与保留用户消息。
 *
 * 内存与 SQLite 实现共用同一份派生逻辑，因此同一组用例在两个存储上运行。
 */
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createContextTranscript } from "../../../src/core/transcript/contextTranscript";
import type { SessionItemDraft, SessionItemStore } from "../../../src/core/transcript/itemStore";
import { MemorySessionItemStore } from "../../../src/core/transcript/memoryItemStore";
import { SESSION_SCHEMA_SQL } from "../../../src/core/transcript/persistence/sqlite/schema";
import { SqliteSessionItemStore } from "../../../src/core/transcript/persistence/sqlite/sqliteItemStore";

const AT = "2026-12-08T10:00:00.000Z";
const SESSION = "conversation-1";

interface Harness {
  store: SessionItemStore;
  transcript: () => ReturnType<typeof createContextTranscript>;
}

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const harnesses: ReadonlyArray<{ name: string; open: () => Promise<Harness> }> = [
  {
    name: "memory",
    async open() {
      const store = new MemorySessionItemStore();
      await store.create(SESSION);
      return {
        store,
        transcript: () => createContextTranscript({ items: store }),
      };
    },
  },
  {
    name: "sqlite",
    async open() {
      const db = new DatabaseSync(":memory:");
      databases.push(db);
      db.exec("PRAGMA foreign_keys = ON");
      db.exec(SESSION_SCHEMA_SQL);
      db.prepare(`
        INSERT INTO sessions
          (conversation_id, scope, workspace_root, created_at, updated_at,
           title, message_count, state_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(SESSION, "conversation", null, AT, AT, "测试会话", 0, "{}");
      const store = new SqliteSessionItemStore(db);
      await store.create(SESSION);
      return {
        store,
        transcript: () => createContextTranscript({ items: store }),
      };
    },
  },
];

describe.each(harnesses)("$name context transcript", ({ open }) => {
  it("keeps messages after the compaction boundary and resolves retained user items", async () => {
    const { store, transcript } = await open();
    await store.appendItems(SESSION, [
      userDraft("u1", "旧问题"),
      textDraft("a1", "m1", "旧回答"),
      turnEndDraft("t1"),
      userDraft("u2", "新问题"),
      textDraft("a2", "m2", "新回答"),
      turnEndDraft("t2"),
      compactionDraft({ throughSeq: 3, throughMessageId: "m1", retainedUserItemIds: ["u1"] }),
    ]);

    const context = transcript();
    const latest = await context.latestCompaction(SESSION);
    expect(latest).toMatchObject({
      throughSeq: 3,
      throughMessageId: "m1",
      retainedUserItemIds: ["u1"],
      messageCount: 2,
      trigger: "auto",
    });

    const view = await context.contextView(SESSION);
    expect(view.retained.map((message) => message.id)).toEqual(["u1"]);
    expect(view.tail.map((message) => message.id)).toEqual(["u2", "m2"]);

    const tail = await context.sequencedMessages(SESSION, { afterSeq: 3 });
    expect(tail.map(({ message, firstSeq, lastSeq }) => [message.id, firstSeq, lastSeq])).toEqual([
      ["u2", 4, 4],
      ["m2", 5, 5],
    ]);

    const all = await context.sequencedMessages(SESSION);
    expect(all.map(({ message, firstSeq, lastSeq }) => [message.id, firstSeq, lastSeq])).toEqual([
      ["u1", 1, 1],
      ["m1", 2, 2],
      ["u2", 4, 4],
      ["m2", 5, 5],
    ]);
  });

  it("reads full messages and the latest compaction from one frame", async () => {
    const { store, transcript } = await open();
    await store.appendItems(SESSION, [
      userDraft("u1", "旧问题"),
      textDraft("a1", "m1", "旧回答"),
      turnEndDraft("t1"),
      userDraft("u2", "新问题"),
      textDraft("a2", "m2", "新回答"),
      turnEndDraft("t2"),
      compactionDraft({ throughSeq: 3, throughMessageId: "m1", retainedUserItemIds: ["u1"] }),
    ]);

    const frame = await transcript().contextFrame(SESSION);
    expect(frame.messages.map((entry) => entry.message.id)).toEqual(["u1", "m1", "u2", "m2"]);
    expect(frame.compaction).toMatchObject({ throughSeq: 3, throughMessageId: "m1" });
  });

  it("attaches the tool's model-visible text to the context view only", async () => {
    const { store, transcript } = await open();
    await store.appendItems(SESSION, [
      userDraft("u1", "查一下"),
      {
        itemId: "call-1",
        status: "complete",
        createdAt: AT,
        turnId: "t1",
        messageId: "m1",
        payload: {
          kind: "tool-call",
          toolCallId: "call-1",
          toolName: "Grep",
          input: { pattern: "x" },
        },
      },
      {
        itemId: "call-1:result",
        status: "complete",
        createdAt: AT,
        turnId: "t1",
        messageId: "m1",
        payload: {
          kind: "tool-result",
          toolCallId: "call-1",
          outcome: "output",
          output: { raw: true },
          modelContent: "bundle.js:1:x",
        },
      },
      turnEndDraft("t1"),
    ]);

    const view = await transcript().contextView(SESSION);
    const toolPart = view.tail
      .flatMap((message) => message.parts ?? [])
      .find((part) => part.kind === "tool");
    expect(toolPart).toMatchObject({ toolCallId: "call-1", modelContent: "bundle.js:1:x" });
  });

  it("projects boundaries from compaction items without leaking the summary into messages", async () => {
    const { store, transcript } = await open();
    await store.appendItems(SESSION, [
      userDraft("u1", "旧问题"),
      textDraft("a1", "m1", "旧回答"),
      turnEndDraft("t1"),
      compactionDraft({ throughSeq: 2, throughMessageId: "m1", instructions: "更短" }),
    ]);

    const context = transcript();
    expect(await context.boundaries(SESSION)).toEqual([
      {
        id: "compaction:operation-1",
        throughMessageId: "m1",
        createdAt: AT,
        summary: "更早的对话已压缩",
        summarizedMessages: 2,
        instructions: "更短",
      },
    ]);
    expect((await context.sequencedMessages(SESSION)).map((entry) => entry.message.id)).toEqual([
      "u1",
      "m1",
    ]);
  });

  it("falls back to the item id when a compaction has no display anchor", async () => {
    const { store, transcript } = await open();
    await store.appendItems(SESSION, [
      userDraft("u1", "旧问题"),
      textDraft("a1", "m1", "旧回答"),
      turnEndDraft("t1"),
      compactionDraft({ throughSeq: 2, retainedUserItemIds: ["missing-user"] }),
    ]);

    const context = transcript();
    const [boundary] = await context.boundaries(SESSION);
    expect(boundary?.throughMessageId).toBe("compaction:operation-1");
    expect((await context.contextView(SESSION)).retained).toEqual([]);
  });
});

function userDraft(id: string, text: string): SessionItemDraft {
  return {
    itemId: id,
    status: "complete",
    createdAt: AT,
    turnId: userTurnOf(id),
    payload: { kind: "user", text, images: [] },
  };
}

function textDraft(itemId: string, messageId: string, text: string): SessionItemDraft {
  return {
    itemId,
    status: "complete",
    createdAt: AT,
    turnId: turnOfMessage(messageId),
    messageId,
    payload: { kind: "text", text },
  };
}

function turnEndDraft(turnId: string): SessionItemDraft {
  return {
    itemId: `${turnId}:end`,
    status: "complete",
    createdAt: AT,
    turnId,
    payload: { kind: "turn-end", stepCount: 1, toolCalls: 0 },
  };
}

function compactionDraft(overrides: {
  throughSeq: number;
  throughMessageId?: string;
  retainedUserItemIds?: string[];
  instructions?: string;
}): SessionItemDraft {
  return {
    itemId: "compaction:operation-1",
    status: "complete",
    createdAt: AT,
    payload: {
      kind: "compaction",
      summary: "更早的对话已压缩",
      throughSeq: overrides.throughSeq,
      ...(overrides.throughMessageId === undefined
        ? {}
        : { throughMessageId: overrides.throughMessageId }),
      ...(overrides.retainedUserItemIds === undefined
        ? {}
        : { retainedUserItemIds: overrides.retainedUserItemIds }),
      messageCount: 2,
      trigger: "auto" as const,
      ...(overrides.instructions === undefined ? {} : { instructions: overrides.instructions }),
    },
  };
}

/** 测试约定：`mN` 消息与 `uN` 用户消息同属第 N 个 Turn。 */
function turnOfMessage(messageId: string): string {
  return `t${messageId.slice(1)}`;
}

function userTurnOf(userId: string): string {
  return `t${userId.slice(1)}`;
}
