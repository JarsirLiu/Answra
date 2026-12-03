/**
 * 新增 `session_inbox`：已接纳、尚未投递的用户输入。
 *
 * pending 不是 transcript 消息；投递时写 `user` 条目并删除对应行。
 * `steer` 属于当前活动 Turn，`queue` 等当前 Turn 收口后作为新 Turn 启动。
 * 列顺序与运行时 schema 一致，旧库只补这一张表，不动 `session_items`。
 */
import { checksumSql } from "../checksum";
import type { Migration } from "../types";

const DDL = `
CREATE TABLE session_inbox (
  conversation_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq > 0),
  input_id TEXT NOT NULL,
  delivery TEXT NOT NULL
    CHECK (delivery IN ('steer','queue')),
  turn_id TEXT,
  text TEXT NOT NULL,
  images_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (conversation_id, seq),
  UNIQUE (conversation_id, input_id),
  CHECK (
    (delivery = 'steer' AND turn_id IS NOT NULL)
    OR (delivery = 'queue' AND turn_id IS NULL)
  ),
  FOREIGN KEY (conversation_id) REFERENCES sessions(conversation_id) ON DELETE CASCADE
);
`;

export const migration: Migration = {
  id: "20261203120000_session_inbox",
  checksum: checksumSql(DDL),
  up(db) {
    db.exec(DDL);
  },
};
