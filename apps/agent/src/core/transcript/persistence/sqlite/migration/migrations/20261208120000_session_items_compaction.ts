/**
 * 放行 `session_items.kind = 'compaction'`：摘要压缩写成 transcript 的一行。
 *
 * SQLite 不能修改 CHECK 约束，只能重建表。迁移在 runner 的事务内执行，所以这里
 * 只放 DDL；旧行按列显式搬运，不依赖 `SELECT *` 的列顺序。
 */
import { checksumSql } from "../checksum";
import type { Migration } from "../types";

const DDL = `
ALTER TABLE session_items RENAME TO session_items_legacy;

CREATE TABLE session_items (
  conversation_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq > 0),
  item_id TEXT NOT NULL,
  kind TEXT NOT NULL
    CHECK (kind IN ('user','text','reasoning','tool-call','tool-result','turn-end','compaction')),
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
    (kind IN ('user','turn-end','compaction') AND message_id IS NULL)
    OR (kind NOT IN ('user','turn-end','compaction') AND message_id IS NOT NULL)
  ),
  CHECK (kind <> 'turn-end' OR turn_id IS NOT NULL),
  CHECK (kind <> 'compaction' OR turn_id IS NULL),
  FOREIGN KEY (conversation_id) REFERENCES sessions(conversation_id) ON DELETE CASCADE
);

CREATE INDEX session_items_conversation_kind_seq
  ON session_items(conversation_id, kind, seq);

INSERT INTO session_items
  (conversation_id, seq, item_id, kind, status, turn_id, message_id,
   author_agent_id, audience_agent_id, created_at, payload_json)
SELECT conversation_id, seq, item_id, kind, status, turn_id, message_id,
       author_agent_id, audience_agent_id, created_at, payload_json
FROM session_items_legacy;

DROP TABLE session_items_legacy;
`;

export const migration: Migration = {
  id: "20261208120000_session_items_compaction",
  checksum: checksumSql(DDL),
  up(db) {
    db.exec(DDL);
  },
};
