/**
 * 面试会话显式模式：`sessions.mode` 列 + `(scope, mode, updated_at)` 索引。
 *
 * 模式此前只能靠 `state_json.snapshot.activeAgentId` 或三个固定会话 ID 推断。
 * 本次把模式变成持久化事实，并回填已存在的面试会话：
 * - 优先按持久化作者 Agent 映射（Turn 跑过的会话都有作者）；
 * - 没跑过 Turn 的固定旧会话按 ID 兜底；
 * - 仍无法判定的行保持 `mode = NULL`，不进入任何模式的历史列表。
 *
 * 字符串字面量必须冻结在这里：迁移一旦发布不能跟着常量改名。`json_valid` 保护
 * 损坏的 `state_json` 不阻断整库升级。
 */
import { checksumSql } from "../checksum";
import type { Migration } from "../types";

const DDL = `
ALTER TABLE sessions ADD COLUMN mode TEXT;

CREATE INDEX sessions_scope_mode_updated
  ON sessions(scope, mode, updated_at DESC, conversation_id ASC);

WITH interview_authors AS (
  SELECT conversation_id,
         json_extract(CASE WHEN json_valid(state_json) THEN state_json ELSE '{}' END,
                      '$.snapshot.activeAgentId') AS agent_id
  FROM sessions
  WHERE scope = 'interview' AND mode IS NULL
)
UPDATE sessions
SET mode = COALESCE(
  CASE (SELECT agent_id FROM interview_authors
        WHERE interview_authors.conversation_id = sessions.conversation_id)
    WHEN 'interview.rehearsal' THEN 'rehearsal'
    WHEN 'interview.coach' THEN 'assist'
    WHEN 'interview.intake' THEN 'intake'
  END,
  CASE conversation_id
    WHEN 'active-interview-conversation' THEN 'rehearsal'
    WHEN 'interview-assist' THEN 'assist'
    WHEN 'interview-intake' THEN 'intake'
  END
)
WHERE scope = 'interview' AND mode IS NULL;
`;

export const migration: Migration = {
  id: "20261129120000_interview_session_mode",
  checksum: checksumSql(DDL),
  up(db) {
    db.exec(DDL);
  },
};
