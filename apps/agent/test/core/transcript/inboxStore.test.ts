import { DatabaseSync } from "node:sqlite";
import type { PendingInputDraft } from "@answra/shared/schema";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionInboxStore } from "../../../src/core/session/inboxStore";
import { MemoryInboxStore } from "../../../src/core/transcript/memoryInboxStore";
import { SESSION_SCHEMA_SQL } from "../../../src/core/transcript/persistence/sqlite/schema";
import { SqliteInboxStore } from "../../../src/core/transcript/persistence/sqlite/sqliteInboxStore";

const AT = "2026-12-03T10:00:00.000Z";
const SESSION = "conversation-1";
const TURN = "turn-1";

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const harnesses: ReadonlyArray<{ name: string; open: () => Promise<SessionInboxStore> }> = [
  {
    name: "memory",
    async open() {
      const store = new MemoryInboxStore();
      await store.create(SESSION);
      return store;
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
      const store = new SqliteInboxStore(db);
      await store.create(SESSION);
      return store;
    },
  },
];

describe.each(harnesses)("$name session inbox store", ({ open }) => {
  it("allocates contiguous seq and lists in admission order", async () => {
    const store = await open();
    await store.admit(steer("s-1", TURN, "第一条"));
    await store.admit(queue("q-1", "第二条"));
    await store.admit(steer("s-2", TURN, "第三条"));

    expect((await store.list(SESSION)).map((item) => [item.inputId, item.seq])).toEqual([
      ["s-1", 1],
      ["q-1", 2],
      ["s-2", 3],
    ]);
    expect(await store.count(SESSION)).toBe(3);
  });

  it("reads only the steers of the requested turn without removing them", async () => {
    const store = await open();
    await store.admit(steer("s-1", TURN, "一"));
    await store.admit(steer("s-2", "turn-2", "二"));
    await store.admit(queue("q-1", "三"));

    expect((await store.listSteers(SESSION, TURN)).map((item) => item.inputId)).toEqual(["s-1"]);
    expect((await store.list(SESSION)).map((item) => item.inputId)).toEqual(["s-1", "s-2", "q-1"]);

    await store.complete(SESSION, ["s-1"]);
    expect((await store.list(SESSION)).map((item) => item.inputId)).toEqual(["s-2", "q-1"]);
  });

  it("peeks the first queued input and confirms it after delivery", async () => {
    const store = await open();
    await store.admit(queue("q-1", "一"));
    await store.admit(queue("q-2", "二"));
    await store.admit(steer("s-1", TURN, "三"));

    expect((await store.peekQueue(SESSION))?.inputId).toBe("q-1");
    expect((await store.peekQueue(SESSION))?.inputId).toBe("q-1");

    await store.complete(SESSION, ["q-1"]);
    expect((await store.peekQueue(SESSION))?.inputId).toBe("q-2");
    expect((await store.list(SESSION)).map((item) => item.inputId)).toEqual(["q-2", "s-1"]);
  });

  it("cancels one input without touching the rest", async () => {
    const store = await open();
    await store.admit(steer("s-1", TURN, "一"));
    await store.admit(steer("s-2", TURN, "二"));

    await store.cancel(SESSION, "s-1");

    expect((await store.list(SESSION)).map((item) => item.inputId)).toEqual(["s-2"]);
  });

  it("demotes a steer to a queued input on recovery", async () => {
    const store = await open();
    await store.admit(steer("s-1", TURN, "一"));

    await store.demoteSteer(SESSION, "s-1");

    const remaining = await store.list(SESSION);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toMatchObject({ inputId: "s-1", delivery: "queue" });
    expect(remaining[0]?.turnId).toBeUndefined();
  });

  it("demotes every steer of a turn when it closes", async () => {
    const store = await open();
    await store.admit(steer("s-1", TURN, "一"));
    await store.admit(queue("q-1", "二"));
    await store.admit(steer("s-2", TURN, "三"));
    await store.admit(steer("s-3", "turn-2", "四"));

    const demoted = await store.demoteTurn(SESSION, TURN);

    expect(demoted.map((item) => item.inputId)).toEqual(["s-1", "s-2"]);
    const remaining = await store.list(SESSION);
    expect(remaining.map((item) => [item.inputId, item.delivery])).toEqual([
      ["s-1", "queue"],
      ["q-1", "queue"],
      ["s-2", "queue"],
      ["s-3", "steer"],
    ]);
    expect(await store.count(SESSION, "queue")).toBe(3);
    expect(await store.count(SESSION, "steer")).toBe(1);
  });

  it("clears all pending", async () => {
    const store = await open();
    await store.admit(steer("s-1", TURN, "一"));
    await store.admit(queue("q-1", "二"));

    await store.cancelAll(SESSION);

    expect(await store.list(SESSION)).toEqual([]);
  });

  it("fails loudly when the session does not exist", async () => {
    const store = await open();
    await expect(store.admit(steer("s-1", TURN, "一", "missing"))).rejects.toThrow(/会话不存在/);
  });
});

function steer(
  inputId: string,
  turnId: string,
  text: string,
  sessionId = SESSION,
): PendingInputDraft {
  return { inputId, sessionId, delivery: "steer", turnId, text, images: [], createdAt: AT };
}

function queue(inputId: string, text: string): PendingInputDraft {
  return { inputId, sessionId: SESSION, delivery: "queue", text, images: [], createdAt: AT };
}
