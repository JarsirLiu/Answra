/** `session_inbox` 的 SQLite 实现：pending-only，取件与取消都以删除行收口。 */
import type { DatabaseSync } from "node:sqlite";
import {
  type PendingInput,
  type PendingInputDraft,
  pendingInputSchema,
  type SessionInputDelivery,
} from "@answra/shared/schema";
import type { SessionInboxStore } from "../../../session/inboxStore";
import { withImmediateTransaction } from "./transaction";

interface InboxRow {
  conversation_id: string;
  seq: number;
  input_id: string;
  delivery: string;
  turn_id: string | null;
  text: string;
  images_json: string;
  created_at: string;
}

export class SqliteInboxStore implements SessionInboxStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  async create(sessionId: string): Promise<void> {
    requireSession(this.db, sessionId);
  }

  async admit(input: PendingInputDraft): Promise<PendingInput> {
    return withImmediateTransaction(this.db, () => {
      requireSession(this.db, input.sessionId);
      const next = this.db
        .prepare(
          "SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM session_inbox WHERE conversation_id = ?",
        )
        .get(input.sessionId) as { next: number };
      const pending = pendingInputSchema.parse({ ...input, seq: Number(next.next) });
      this.db
        .prepare(
          `INSERT INTO session_inbox
             (conversation_id, seq, input_id, delivery, turn_id, text, images_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          pending.sessionId,
          pending.seq,
          pending.inputId,
          pending.delivery,
          pending.turnId ?? null,
          pending.text,
          JSON.stringify(pending.images),
          pending.createdAt,
        );
      return pending;
    });
  }

  async list(sessionId: string): Promise<readonly PendingInput[]> {
    return this.rows(
      "SELECT * FROM session_inbox WHERE conversation_id = ? ORDER BY seq",
      sessionId,
    );
  }

  async listSteers(sessionId: string, turnId: string): Promise<readonly PendingInput[]> {
    return this.rows(
      `SELECT * FROM session_inbox
       WHERE conversation_id = ? AND delivery = 'steer' AND turn_id = ?
       ORDER BY seq`,
      sessionId,
      turnId,
    );
  }

  async peekQueue(sessionId: string): Promise<PendingInput | undefined> {
    return this.rows(
      `SELECT * FROM session_inbox
       WHERE conversation_id = ? AND delivery = 'queue'
       ORDER BY seq LIMIT 1`,
      sessionId,
    )[0];
  }

  async complete(sessionId: string, inputIds: readonly string[]): Promise<void> {
    if (inputIds.length === 0) return;
    const placeholders = inputIds.map(() => "?").join(", ");
    this.db
      .prepare(
        `DELETE FROM session_inbox
         WHERE conversation_id = ? AND input_id IN (${placeholders})`,
      )
      .run(sessionId, ...inputIds);
  }

  async cancel(sessionId: string, inputId: string): Promise<void> {
    this.db
      .prepare("DELETE FROM session_inbox WHERE conversation_id = ? AND input_id = ?")
      .run(sessionId, inputId);
  }

  async cancelAll(sessionId: string): Promise<void> {
    this.db.prepare("DELETE FROM session_inbox WHERE conversation_id = ?").run(sessionId);
  }

  async promoteAsTurn(sessionId: string, inputId: string): Promise<void> {
    this.db
      .prepare(
        `UPDATE session_inbox SET delivery = 'queue', turn_id = NULL
         WHERE conversation_id = ? AND input_id = ? AND delivery = 'steer'`,
      )
      .run(sessionId, inputId);
  }

  async count(sessionId: string, delivery?: SessionInputDelivery): Promise<number> {
    const row = (
      delivery === undefined
        ? this.db
            .prepare("SELECT COUNT(*) AS count FROM session_inbox WHERE conversation_id = ?")
            .get(sessionId)
        : this.db
            .prepare(
              "SELECT COUNT(*) AS count FROM session_inbox WHERE conversation_id = ? AND delivery = ?",
            )
            .get(sessionId, delivery)
    ) as { count: number };
    return Number(row.count);
  }

  async clear(sessionId: string): Promise<void> {
    await this.cancelAll(sessionId);
  }

  private rows(sql: string, ...params: Array<string | number>): PendingInput[] {
    return (this.db.prepare(sql).all(...params) as unknown as InboxRow[]).map(toPendingInput);
  }
}

function toPendingInput(row: InboxRow): PendingInput {
  return pendingInputSchema.parse({
    inputId: row.input_id,
    sessionId: row.conversation_id,
    delivery: row.delivery,
    ...(row.turn_id === null ? {} : { turnId: row.turn_id }),
    text: row.text,
    images: JSON.parse(row.images_json) as unknown,
    createdAt: row.created_at,
    seq: Number(row.seq),
  });
}

/** 删除会话的全部收件箱行；与条目一样显式删除，不依赖连接级 `foreign_keys` 开关。 */
export function deleteSessionInboxRows(db: DatabaseSync, conversationId: string): void {
  db.prepare("DELETE FROM session_inbox WHERE conversation_id = ?").run(conversationId);
}

function requireSession(db: DatabaseSync, sessionId: string): void {
  const row = db
    .prepare("SELECT 1 AS present FROM sessions WHERE conversation_id = ?")
    .get(sessionId);
  if (row === undefined) throw new Error(`会话不存在，无法读写收件箱：${sessionId}`);
}
