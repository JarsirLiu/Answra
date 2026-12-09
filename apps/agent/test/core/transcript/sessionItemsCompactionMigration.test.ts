/**
 * `session_items` 重建迁移：旧行原样保留，并放行 `compaction` 这类无消息归属的条目。
 *
 * SQLite 不能修改 CHECK，迁移必须走整表重建；这里直接验证重建后的约束与数据。
 */
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migration } from "../../../src/core/transcript/persistence/sqlite/migration/migrations/20261208120000_session_items_compaction";

const AT = "2026-12-08T10:00:00.000Z";
const RELEASED_SCHEMA = `
CREATE TABLE sessions (
  conversation_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  workspace_root TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  title TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0,
  next_seq INTEGER NOT NULL DEFAULT 1,
  open_turn_id TEXT,
  state_json TEXT NOT NULL,
  mode TEXT
);

CREATE TABLE session_items (
  conversation_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq > 0),
  item_id TEXT NOT NULL,
  kind TEXT NOT NULL
    CHECK (kind IN ('user','text','reasoning','tool-call','tool-result','turn-end')),
  status TEXT NOT NULL
    CHECK (status IN ('complete','interrupted','failed')),
  turn_id TEXT,
  message_id TEXT,
  author_agent_id TEXT,
  audience_agent_id TEXT,
  created_at TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY (conversation_id, seq),
  UNIQUE (conversation_id, item_id),
  CHECK (
    (kind IN ('user','turn-end') AND message_id IS NULL)
    OR (kind NOT IN ('user','turn-end') AND message_id IS NOT NULL)
  ),
  CHECK (kind <> 'turn-end' OR turn_id IS NOT NULL),
  FOREIGN KEY (conversation_id) REFERENCES sessions(conversation_id) ON DELETE CASCADE
);
`;

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

describe("session items compaction migration", () => {
  it("rebuilds the table, keeps existing rows and allows compaction rows", () => {
    const db = new DatabaseSync(":memory:");
    databases.push(db);
    db.exec("PRAGMA foreign_keys = ON");
    db.exec(RELEASED_SCHEMA);
    db.prepare(`
      INSERT INTO sessions
        (conversation_id, scope, created_at, updated_at, title, state_json)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run("c1", "conversation", AT, AT, "旧会话", "{}");
    db.prepare(`
      INSERT INTO session_items
        (conversation_id, seq, item_id, kind, status, turn_id, message_id,
         created_at, payload_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("c1", 1, "u1", "user", "complete", "turn-1", null, AT, '{"kind":"user"}');

    migration.up(db);

    expect(db.prepare("SELECT COUNT(*) AS count FROM session_items").get()).toEqual({ count: 1 });
    expect(db.prepare("SELECT item_id, kind, seq FROM session_items").get()).toEqual({
      item_id: "u1",
      kind: "user",
      seq: 1,
    });

    const insert = db.prepare(`
      INSERT INTO session_items
        (conversation_id, seq, item_id, kind, status, turn_id, message_id,
         created_at, payload_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    expect(() =>
      insert.run("c1", 2, "compaction:op", "compaction", "complete", null, null, AT, "{}"),
    ).not.toThrow();
    expect(() =>
      insert.run("c1", 3, "compaction:turn", "compaction", "complete", "turn-1", null, AT, "{}"),
    ).toThrow();
    expect(() =>
      insert.run("c1", 4, "compaction:message", "compaction", "complete", null, "m1", AT, "{}"),
    ).toThrow();
    expect(() =>
      insert.run("c1", 5, "text:no-message", "text", "complete", "turn-1", null, AT, "{}"),
    ).toThrow();
  });
});
