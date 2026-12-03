/** 会话输入收件箱的运行时编排：接纳、投递与恢复改挂；只由 Scheduler 在串行点调用。 */
import type { ConversationMessage } from "@answra/shared";
import type { PendingInput, TurnSource } from "@answra/shared/schema";
import type { SessionItemStore } from "../transcript/itemStore";
import type { SessionId, TurnId, TurnRecorder, TurnRunContext, TurnSubmission } from "./contracts";
import { turnId } from "./contracts";
import { isQueueCandidate, pendingInputMessage } from "./inbox";
import type { SessionInboxStore } from "./inboxStore";

/** queue 行启动新 Turn 所需的提交上下文；重启后由恢复重新注入。 */
export interface InboxTurnMeta {
  runtime: TurnRunContext;
  source: TurnSource;
  agentId: string;
}

export interface NextInboxTurn extends InboxTurnMeta {
  pending: PendingInput;
}

export interface TurnInboxOptions {
  sessionId: SessionId;
  items: SessionItemStore;
  store: SessionInboxStore;
  recorder: TurnRecorder;
  now?: () => Date;
}

export class TurnInbox {
  private readonly sessionId: SessionId;
  private readonly items: SessionItemStore;
  private readonly store: SessionInboxStore;
  private readonly recorder: TurnRecorder;
  private readonly now: () => Date;
  private readonly meta = new Map<string, InboxTurnMeta>();

  constructor({ sessionId, items, store, recorder, now }: TurnInboxOptions) {
    this.sessionId = sessionId;
    this.items = items;
    this.store = store;
    this.recorder = recorder;
    this.now = now ?? (() => new Date());
  }

  admitSteer(input: ConversationMessage, target: TurnId): Promise<PendingInput> {
    return this.store.admit({
      inputId: input.id,
      sessionId: this.sessionId,
      delivery: "steer",
      turnId: target,
      text: input.text,
      images: input.images.map((image) => ({ ...image })),
      createdAt: this.now().toISOString(),
    });
  }

  async admitQueue(submission: TurnSubmission): Promise<PendingInput> {
    const input = submission.input;
    if (input === undefined) throw new Error("排队输入缺少用户输入");
    const pending = await this.store.admit({
      inputId: input.id,
      sessionId: this.sessionId,
      delivery: "queue",
      text: input.text,
      images: input.images.map((image) => ({ ...image })),
      createdAt: this.now().toISOString(),
    });
    this.meta.set(pending.inputId, {
      runtime: submission.runtime,
      source: submission.source,
      agentId: submission.agentId,
    });
    return pending;
  }

  async consumeSteers(target: TurnId): Promise<boolean> {
    const pending = await this.store.listSteers(this.sessionId, target);
    for (const input of pending) {
      // 先写 transcript 再删行；写失败时该行仍在，恢复会按 durable item_id 去重。
      await this.recorder.recordSteer(this.sessionId, pendingInputMessage(input), target);
      await this.store.complete(this.sessionId, [input.inputId]);
    }
    return pending.length > 0;
  }

  async hasSteers(target: TurnId): Promise<boolean> {
    return (await this.store.listSteers(this.sessionId, target)).length > 0;
  }

  list(): Promise<readonly PendingInput[]> {
    return this.store.list(this.sessionId);
  }

  /** 取消单条 pending；不写 transcript、不写 turn-end。 */
  async cancel(inputId: string): Promise<void> {
    await this.store.cancel(this.sessionId, inputId);
    this.meta.delete(inputId);
  }

  /** 队首 queue 输入及其提交上下文；调用方必须先用 `deliverQueue` 落账再启动 Turn。 */
  async nextQueue(): Promise<NextInboxTurn | undefined> {
    const pending = await this.store.peekQueue(this.sessionId);
    if (pending === undefined) return undefined;
    const meta = this.meta.get(pending.inputId);
    if (meta === undefined) {
      throw new Error(`排队输入缺少运行时上下文，请先 recover：${pending.inputId}`);
    }
    return { pending, ...meta };
  }

  /** 两阶段投递 queue：先写 user 条目，确认成功后再删收件箱行。 */
  async deliverQueue(pending: PendingInput, input: ConversationMessage): Promise<void> {
    await this.recorder.recordUserMessage(this.sessionId, input, turnId(pending.inputId));
    await this.store.complete(this.sessionId, [pending.inputId]);
    this.meta.delete(pending.inputId);
  }

  /**
   * 启动恢复：已写入 durable 条目的行属于已完成投递，直接删除；剩余 steer 与 queue
   * 一起改挂为下一个新 Turn。恢复发生在任何客户端认领之前，不会造成跟踪缺口。
   */
  async resume(
    runtime: TurnRunContext,
    defaults: { source: TurnSource; agentId: string },
  ): Promise<void> {
    const delivered = new Set(
      (await this.items.readItems(this.sessionId)).map((item) => item.itemId),
    );
    for (const item of await this.store.list(this.sessionId)) {
      if (!delivered.has(item.inputId)) continue;
      await this.store.complete(this.sessionId, [item.inputId]);
      this.meta.delete(item.inputId);
    }
    await this.promoteSteers({
      runtime,
      source: defaults.source,
      agentId: defaults.agentId,
    });
    for (const item of (await this.store.list(this.sessionId)).filter(isQueueCandidate)) {
      if (this.meta.has(item.inputId)) continue;
      this.meta.set(item.inputId, {
        runtime,
        source: defaults.source,
        agentId: defaults.agentId,
      });
    }
  }

  /**
   * idle 边界：把已接纳但没能投递进 Turn 的 steer 改挂为下一个 Turn 的输入。
   *
   * 只允许在 Turn 已经结束（异常收口或崩溃恢复）时调用；正常收口由 `trySeal`
   * 闸门保证这里没有 steer。调用后由 Scheduler 的 `scheduleNext` 立即启动新 Turn。
   */
  async promoteSteers(meta: InboxTurnMeta): Promise<number> {
    const steers = (await this.store.list(this.sessionId)).filter(
      (item) => item.delivery === "steer",
    );
    for (const item of steers) {
      await this.store.promoteAsTurn(this.sessionId, item.inputId);
      this.meta.set(item.inputId, meta);
    }
    return steers.length;
  }

  /** 正常退出或取消活动 Turn：丢弃全部 pending，返回需要向等待方收口的 queue 行。 */
  async dropAll(): Promise<readonly PendingInput[]> {
    const dropped = (await this.store.list(this.sessionId)).filter(isQueueCandidate);
    await this.store.cancelAll(this.sessionId);
    this.meta.clear();
    return dropped;
  }

  count(): Promise<number> {
    return this.store.count(this.sessionId);
  }

  countQueue(): Promise<number> {
    return this.store.count(this.sessionId, "queue");
  }
}
