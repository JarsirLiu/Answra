/**
 * 会话删除的唯一组合点：先删持久化条目，再释放所属领域的运行时。
 *
 * 领域只负责「丢掉自己持有的会话状态」（scheduler、令牌、恢复标记等），
 * 宿主负责按持久化事实选择领域。顺序不能颠倒：catalog 的「回复未完成」
 * 守卫必须先于取消，否则释放会绕过守卫并给已删会话补写终态记录。
 */
import type { ConversationSessionScope, ConversationSessionSummary } from "@answra/shared";
import type { ConversationSessionCatalog } from "./core/transcript/catalog";

/** 领域释放会话运行时的能力；只丢内存，不写 store。 */
export interface SessionRuntimeReleaser {
  releaseConversation(conversationId: string): Promise<void>;
}

export interface SessionDeletionExpectation {
  scope?: ConversationSessionScope;
  /** 同一 scope 内的持久化子模式（当前仅面试使用）。 */
  mode?: string;
}

export interface SessionDeletionOptions {
  catalog: Pick<ConversationSessionCatalog, "getSession" | "delete">;
  /** 按持久化事实选释放目标；返回 undefined 表示该宿主不持有这个领域。 */
  resolve: (summary: ConversationSessionSummary) => SessionRuntimeReleaser | undefined;
  /** 宿主自有的会话级残留（角色登记、朗读序号等），与领域运行时一起清掉。 */
  onReleased?: (conversationId: string) => void;
}

export interface SessionDeletion {
  deleteConversation(conversationId: string, expected?: SessionDeletionExpectation): Promise<void>;
}

/** worker 宿主持有的四个可删除领域；面试一个 scope 内按模式分属三个实例。 */
export interface WorkerSessionReleasers {
  conversation: SessionRuntimeReleaser;
  interview: SessionRuntimeReleaser;
  interviewAssist: SessionRuntimeReleaser;
  interviewIntake: SessionRuntimeReleaser;
}

/**
 * scope/mode → 领域实例的唯一映射。
 *
 * 面试一个 scope 三种模式，各自持有独立 `SessionRuntime`；按持久化 `mode`
 * 选错实例就释放不到真正的 scheduler。coding 不在此 worker 内，answer 没有
 * 持久化历史，二者都返回 undefined，由调用方显式拒绝。
 */
export function resolveWorkerSessionReleaser(
  apps: WorkerSessionReleasers,
): (summary: ConversationSessionSummary) => SessionRuntimeReleaser | undefined {
  return (summary) => {
    switch (summary.scope) {
      case "conversation":
        return apps.conversation;
      case "interview":
        if (summary.mode === "assist") return apps.interviewAssist;
        if (summary.mode === "intake") return apps.interviewIntake;
        // 缺省 mode 按演练兼容旧记录。
        return apps.interview;
      default:
        return undefined;
    }
  };
}

export function createSessionDeletion({
  catalog,
  resolve,
  onReleased,
}: SessionDeletionOptions): SessionDeletion {
  return {
    async deleteConversation(conversationId, expected) {
      // 先确认持久化身份与调用方预期一致，避免把删除落到别的领域。
      const summary = await catalog.getSession(conversationId);
      if (summary === undefined || !matches(summary, expected))
        throw new Error("会话不存在或不属于当前 scope");
      const releaser = resolve(summary);
      if (releaser === undefined) throw new Error("当前宿主不支持删除该会话");

      // busy 守卫在 catalog 内部；必须先删条目再释放，不能反过来。
      await catalog.delete(conversationId);
      try {
        await releaser.releaseConversation(conversationId);
      } finally {
        // 条目已经删除，宿主残留不能因为释放失败而继续累积。
        onReleased?.(conversationId);
      }
    },
  };
}

function matches(
  summary: ConversationSessionSummary,
  expected: SessionDeletionExpectation | undefined,
): boolean {
  if (expected === undefined) return true;
  if (expected.scope !== undefined && summary.scope !== expected.scope) return false;
  if (expected.mode !== undefined && summary.mode !== expected.mode) return false;
  return true;
}
