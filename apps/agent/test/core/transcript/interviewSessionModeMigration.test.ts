import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migration } from "../../../src/core/transcript/persistence/sqlite/migration/migrations/20261129120000_interview_session_mode";

/** 加 `mode` 列之前的 `sessions` 形状；只保留回填用到的列，避免复制整份基线。 */
const OLD_SESSIONS_SCHEMA_SQL = `
CREATE TABLE sessions (
  conversation_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  state_json TEXT NOT NULL
);
`;

const AT = "2026-11-29T10:00:00.000Z";

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function openDatabase(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec(OLD_SESSIONS_SCHEMA_SQL);
  return db;
}

function insertSession(
  db: DatabaseSync,
  conversationId: string,
  scope: string,
  stateJson: string,
): void {
  db.prepare(
    "INSERT INTO sessions (conversation_id, scope, updated_at, state_json) VALUES (?, ?, ?, ?)",
  ).run(conversationId, scope, AT, stateJson);
}

function stateWithAuthor(activeAgentId: string): string {
  return JSON.stringify({ snapshot: { activeAgentId } });
}

function modes(db: DatabaseSync): Map<string, string | null> {
  const rows = db
    .prepare("SELECT conversation_id, mode FROM sessions ORDER BY conversation_id ASC")
    .all() as unknown as { conversation_id: string; mode: string | null }[];
  return new Map(rows.map((row) => [row.conversation_id, row.mode]));
}

describe("interview session mode migration", () => {
  it("backfills mode from the persisted author agent before falling back to fixed ids", () => {
    const db = openDatabase();
    insertSession(db, "iv-author-rehearsal", "interview", stateWithAuthor("interview.rehearsal"));
    insertSession(db, "iv-author-assist", "interview", stateWithAuthor("interview.coach"));
    insertSession(db, "iv-author-intake", "interview", stateWithAuthor("interview.intake"));
    insertSession(db, "active-interview-conversation", "interview", "{}");
    insertSession(db, "interview-assist", "interview", "{}");
    insertSession(db, "interview-intake", "interview", "{}");
    insertSession(db, "iv-unknown", "interview", "{}");
    insertSession(db, "iv-corrupt", "interview", "{not json");

    migration.up(db);

    expect(modes(db)).toEqual(
      new Map<string, string | null>([
        ["active-interview-conversation", "rehearsal"],
        ["interview-assist", "assist"],
        ["interview-intake", "intake"],
        ["iv-author-assist", "assist"],
        ["iv-author-intake", "intake"],
        ["iv-author-rehearsal", "rehearsal"],
        ["iv-corrupt", null],
        ["iv-unknown", null],
      ]),
    );
  });

  it("leaves other scopes untouched", () => {
    const db = openDatabase();
    insertSession(db, "coding-1", "coding", stateWithAuthor("interview.rehearsal"));
    insertSession(db, "iv-author", "interview", stateWithAuthor("interview.coach"));

    migration.up(db);

    expect(modes(db)).toEqual(
      new Map<string, string | null>([
        ["coding-1", null],
        ["iv-author", "assist"],
      ]),
    );
  });

  it("creates the scope + mode index", () => {
    const db = openDatabase();
    migration.up(db);

    const indexes = (
      db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'index' ORDER BY name ASC")
        .all() as unknown as { name: string }[]
    ).map((row) => row.name);
    expect(indexes).toContain("sessions_scope_mode_updated");
  });
});
