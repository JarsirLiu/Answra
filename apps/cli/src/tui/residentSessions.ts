/** 常驻会话容量策略：记录使用顺序与模型记忆并给出回收名单；不持有会话对象或宿主。 */
import type { ConversationModelConfig } from "@answra/shared";
import type { TuiSessionPresence } from "./app/sessionPresence";

/** 单个驻留会话的可回收判定事实；由控制器在需要腾位置时采集。 */
export interface ResidentSessionFacts {
  readonly conversationId: string;
  /** durable presence；缺省表示尚未发布，按不可回收处理。 */
  readonly presence?: TuiSessionPresence;
  /** 会话自身是否仍有未收口的 Turn 或提交中的请求。 */
  readonly sessionBusy: boolean;
  /** 宿主是否提供释放运行时的端口。 */
  readonly releasable: boolean;
  /** 持久化摘要中的消息数；缺省表示没有该行或查询失败。 */
  readonly messageCount?: number;
}

/**
 * 一个驻留会话能否被回收。
 *
 * 只回收「确定空闲且仍能在历史里找回」的会话：运行中、有排队、有未读完成、
 * 宿主不支持释放、没有持久化消息都保留驻留——宁可短暂超过上限，也不丢状态。
 */
export function isReclaimable(facts: ResidentSessionFacts): boolean {
  const presence = facts.presence;
  if (presence === undefined) return false;
  // presence 已把异常收口后提升的 Turn（openTurnId）算作 running。
  if (presence.status !== "idle") return false;
  if (presence.queued > 0) return false;
  if (presence.attention) return false;
  if (facts.sessionBusy) return false;
  if (!facts.releasable) return false;
  return facts.messageCount !== undefined && facts.messageCount > 0;
}

/**
 * 常驻会话的容量与记忆。
 *
 * 使用顺序用单调递增序号表达：LRU 只需要顺序，不需要墙钟，也不会出现同刻并列。
 * 模型记忆保证同一 `conversationId` 在回收前后使用同一份配置。
 */
export class ResidentSessions {
  private readonly limit: number;
  private readonly lastUsed = new Map<string, number>();
  private readonly models = new Map<string, ConversationModelConfig>();
  private useCount = 0;

  constructor(limit: number) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error("常驻会话上限必须是正整数。");
    }
    this.limit = limit;
  }

  /** 记录一次使用：注册、切回、提交或离开活动会话时调用。 */
  touch(conversationId: string): void {
    this.useCount += 1;
    this.lastUsed.set(conversationId, this.useCount);
  }

  /** 记住会话的模型配置，供回收后重开使用。 */
  rememberModel(conversationId: string, model: ConversationModelConfig): void {
    this.models.set(conversationId, model);
  }

  modelOf(conversationId: string): ConversationModelConfig | undefined {
    return this.models.get(conversationId);
  }

  /** 会话被删除或目标释放：使用顺序与模型记忆一并丢弃。 */
  forget(conversationId: string): void {
    this.lastUsed.delete(conversationId);
    this.models.delete(conversationId);
  }

  clear(): void {
    this.lastUsed.clear();
    this.models.clear();
  }

  /**
   * 为新会话腾位置时要回收的会话，最久未用在前。
   *
   * 返回数量不超过超出量；没有可回收候选时返回空数组，由调用方接受软超限。
   */
  planReclaims(
    residents: readonly ResidentSessionFacts[],
    activeConversationId: string | undefined,
    incoming = 1,
  ): readonly string[] {
    const overflow = residents.length + incoming - this.limit;
    if (overflow <= 0) return [];
    return residents
      .filter((facts) => facts.conversationId !== activeConversationId && isReclaimable(facts))
      .sort((left, right) => this.orderOf(left) - this.orderOf(right))
      .slice(0, overflow)
      .map((facts) => facts.conversationId);
  }

  private orderOf(facts: ResidentSessionFacts): number {
    return this.lastUsed.get(facts.conversationId) ?? 0;
  }
}
