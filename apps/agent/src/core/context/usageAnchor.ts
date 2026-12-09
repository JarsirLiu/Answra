/** usage 锚点生命周期：记录最近一次成功请求的实报输入量与消息边界，每步成功即提交。 */
import type { TurnOutcome } from "@answra/shared/schema";
import type { ContextUsageAnchor } from "../transcript/contextState";
import type { ConversationStore } from "../transcript/store";

export type ContextStateStore = Pick<ConversationStore, "loadContextState" | "saveContextState">;

/** 请求发出前登记的估算与消息边界；只存在于内存。 */
interface StagedRequest {
  estimatedTokens: number;
  coveredMessages: number;
}

interface PendingUsageAnchor {
  staged?: StagedRequest;
  /** 最近一次成功请求的实报值；每步成功即提交。 */
  latest?: StagedRequest & { inputTokens: number };
}

/** 只保存内存中的待定锚点；每步成功即写入 ContextState，失败或中断时丢弃未提交的待定值。 */
export class ContextUsageAnchorTracker {
  private readonly store: ContextStateStore;
  private readonly now: () => Date;
  private readonly pending = new Map<string, PendingUsageAnchor>();

  constructor({ store, now = () => new Date() }: { store: ContextStateStore; now?: () => Date }) {
    this.store = store;
    this.now = now;
  }

  /** 在请求发出前登记最终投影的原始估算与消息边界。 */
  stage(conversationId: string, staged: StagedRequest): void {
    const pending = this.pending.get(conversationId);
    if (pending) {
      pending.staged = staged;
      return;
    }
    this.pending.set(conversationId, { staged });
  }

  /** 消费 step 结算：把该 step 首个请求的实报值记成最近一次成功请求。 */
  recordStepFinished(conversationId: string, input: { inputTokens?: number }): void {
    const pending = this.pending.get(conversationId);
    const staged = pending?.staged;
    if (!pending || staged === undefined) return;
    pending.staged = undefined;
    if (input.inputTokens === undefined || input.inputTokens <= 0) return;
    pending.latest = { ...staged, inputTokens: input.inputTokens };
  }

  /**
   * 丢弃本 Turn 已测得的实报，但保留请求发出前登记的估算。
   *
   * 压缩成功会重写模型投影，压缩前的实报不再描述新请求；若继续当判定下界，
   * 同一个 Turn 的下一步会被旧值顶过阈值再压一次。
   */
  discardMeasured(conversationId: string): void {
    const pending = this.pending.get(conversationId);
    if (pending === undefined) return;
    pending.latest = undefined;
  }

  /** 本 Turn 内最近一步的实报输入量；与已提交锚点同源，供同 Turn 下一步判定使用。 */
  latestMeasured(conversationId: string): number | undefined {
    const latest = this.pending.get(conversationId)?.latest;
    if (latest === undefined || latest.inputTokens <= 0) return undefined;
    return latest.inputTokens;
  }

  /**
   * 每一步成功即提交，下一步在同一 Turn 内也能读到最新实报；Turn 结束时再确认一次。
   * 保留 pending，Turn 失败时才丢弃待定值，已发出的真实请求测量仍保留。
   */
  async commitLatest(conversationId: string): Promise<void> {
    const latest = this.pending.get(conversationId)?.latest;
    if (latest === undefined) return;
    await this.save(conversationId, {
      inputTokens: latest.inputTokens,
      estimatedTokens: latest.estimatedTokens,
      coveredMessages: latest.coveredMessages,
      createdAt: this.now().toISOString(),
    });
  }

  async recordTurnFinished(conversationId: string, outcome: TurnOutcome): Promise<void> {
    if (outcome === "completed") await this.commit(conversationId);
    else this.pending.delete(conversationId);
  }

  private async commit(conversationId: string): Promise<void> {
    const pending = this.pending.get(conversationId);
    this.pending.delete(conversationId);
    const latest = pending?.latest;
    if (latest === undefined) return;
    if (latest.inputTokens <= 0 || latest.estimatedTokens <= 0 || latest.coveredMessages < 0) {
      return;
    }
    await this.save(conversationId, {
      inputTokens: latest.inputTokens,
      estimatedTokens: latest.estimatedTokens,
      coveredMessages: latest.coveredMessages,
      createdAt: this.now().toISOString(),
    });
  }

  private async save(conversationId: string, anchor: ContextUsageAnchor): Promise<void> {
    try {
      const state = (await this.store.loadContextState(conversationId)) ?? {};
      await this.store.saveContextState(conversationId, { ...state, usageAnchor: anchor });
    } catch (error) {
      console.warn("[context-usage] anchor save failed", {
        conversationId,
        error: errorText(error),
      });
    }
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "usage 锚点写入失败";
}
