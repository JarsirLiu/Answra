/** 输入收件箱的内存实现：answer 域与测试用；语义与 SQLite 实现逐条一致。 */
import {
  type PendingInput,
  pendingInputSchema,
  type SessionInputDelivery,
} from "@answra/shared/schema";
import { isSteerOf } from "../session/inbox";
import type { SessionInboxStore } from "../session/inboxStore";

export class MemoryInboxStore implements SessionInboxStore {
  private readonly sessions = new Map<string, PendingInput[]>();

  async create(sessionId: string): Promise<void> {
    if (this.sessions.has(sessionId)) return;
    this.sessions.set(sessionId, []);
  }

  async admit(input: Parameters<SessionInboxStore["admit"]>[0]): Promise<PendingInput> {
    const items = this.require(input.sessionId);
    const seq = items.reduce((max, item) => Math.max(max, item.seq), 0) + 1;
    const pending = pendingInputSchema.parse({ ...input, seq });
    items.push(pending);
    return pending;
  }

  async list(sessionId: string): Promise<readonly PendingInput[]> {
    return sorted(this.sessions.get(sessionId) ?? []);
  }

  async listSteers(sessionId: string, turnId: string): Promise<readonly PendingInput[]> {
    return sorted(this.require(sessionId).filter((item) => isSteerOf(item, turnId)));
  }

  async peekQueue(sessionId: string): Promise<PendingInput | undefined> {
    return sorted(this.require(sessionId)).find((item) => item.delivery === "queue");
  }

  async complete(sessionId: string, inputIds: readonly string[]): Promise<void> {
    if (inputIds.length === 0) return;
    const ids = new Set(inputIds);
    this.sessions.set(
      sessionId,
      this.require(sessionId).filter((item) => !ids.has(item.inputId)),
    );
  }

  async cancel(sessionId: string, inputId: string): Promise<void> {
    const items = this.require(sessionId);
    this.sessions.set(
      sessionId,
      items.filter((item) => item.inputId !== inputId),
    );
  }

  async cancelAll(sessionId: string): Promise<void> {
    this.sessions.set(sessionId, []);
  }

  async demoteSteer(sessionId: string, inputId: string): Promise<void> {
    const items = this.require(sessionId);
    this.sessions.set(
      sessionId,
      items.map((item) => {
        if (item.inputId !== inputId) return item;
        const { turnId: _turnId, ...rest } = item;
        return pendingInputSchema.parse({ ...rest, delivery: "queue" });
      }),
    );
  }

  async demoteTurn(sessionId: string, turnId: string): Promise<readonly PendingInput[]> {
    const items = this.require(sessionId);
    const demoted = sorted(items.filter((item) => isSteerOf(item, turnId))).map((item) => {
      const { turnId: _turnId, ...rest } = item;
      return pendingInputSchema.parse({ ...rest, delivery: "queue" });
    });
    if (demoted.length === 0) return [];
    const byId = new Map(demoted.map((item) => [item.inputId, item]));
    this.sessions.set(
      sessionId,
      items.map((item) => byId.get(item.inputId) ?? item),
    );
    return demoted;
  }

  async count(sessionId: string, delivery?: SessionInputDelivery): Promise<number> {
    const items = this.sessions.get(sessionId) ?? [];
    return delivery === undefined
      ? items.length
      : items.filter((item) => item.delivery === delivery).length;
  }

  async clear(sessionId: string): Promise<void> {
    this.sessions.set(sessionId, []);
  }

  private require(sessionId: string): PendingInput[] {
    const items = this.sessions.get(sessionId);
    if (items === undefined) throw new Error(`会话不存在，无法读写收件箱：${sessionId}`);
    return items;
  }
}

function sorted(items: readonly PendingInput[]): PendingInput[] {
  return [...items].sort((left, right) => left.seq - right.seq);
}
