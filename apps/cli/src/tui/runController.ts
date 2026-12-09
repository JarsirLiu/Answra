/** TUI 会话运行编排：每会话复用 host 队列，活动会话投影到 view store。 */
import type { ConversationModelConfig, ConversationSnapshot } from "@answra/shared";
import type { ImageAttachment } from "../image/attachment";
import type { CodingSession } from "../session/codingSession";
import type { TuiSessionRunStatus, TuiSessionRuntimeFact } from "./app/sessionPresence";
import type { TuiViewStore } from "./app/viewStore";
import type { TuiRuntime } from "./commands/access";
import { SessionRunQueue } from "./sessionRunQueue";

export type TuiSessionFactory = (
  model: ConversationModelConfig,
  accessToken?: string,
  conversationId?: string,
) => CodingSession;

interface SessionRuntime {
  conversationId: string;
  readonly session: CodingSession;
  readonly runs: SessionRunQueue;
  /** 本轮连续运行的起点；由队列 busy 跃迁维护，供后台耗时展示。 */
  startedAt?: number;
}

export interface TuiRunControllerOptions {
  readonly store: TuiViewStore;
  readonly createSession?: TuiSessionFactory;
  readonly resolveAccessToken: () => Promise<string | undefined>;
  /** 活动会话变化时的唯一通知口；远程目标用它记住下次要恢复的会话。 */
  readonly onConversationChange?: (conversationId: string) => void;
}

export class TuiRunController {
  private readonly store: TuiViewStore;
  private readonly createSession?: TuiSessionFactory;
  private readonly resolveAccessToken: () => Promise<string | undefined>;
  private readonly onConversationChange?: (conversationId: string) => void;
  private readonly runtimes = new Map<string, SessionRuntime>();
  private activeId?: string;

  constructor({
    store,
    createSession,
    resolveAccessToken,
    onConversationChange,
  }: TuiRunControllerOptions) {
    this.store = store;
    this.createSession = createSession;
    this.resolveAccessToken = resolveAccessToken;
    this.onConversationChange = onConversationChange;
  }

  get activeSession(): CodingSession | undefined {
    return this.activeRuntime()?.session;
  }

  register(next: CodingSession): SessionRuntime {
    const existing = this.runtimes.get(next.currentConversationId);
    if (existing !== undefined) {
      this.activeId = existing.conversationId;
      this.onConversationChange?.(existing.conversationId);
      this.publishSessions();
      return existing;
    }
    let runtime: SessionRuntime;
    const runs = new SessionRunQueue({
      session: next,
      onChange: () => this.sync(runtime),
      onFailure: (error) => this.reportFailure(runtime, error),
      onSteered: () => this.reportSteered(runtime),
    });
    runtime = {
      conversationId: next.currentConversationId,
      session: next,
      runs,
    };
    this.runtimes.set(runtime.conversationId, runtime);
    this.activeId = runtime.conversationId;
    this.onConversationChange?.(runtime.conversationId);
    this.publishSessions();
    return runtime;
  }

  runtime(): TuiRuntime {
    const active = this.activeRuntime();
    // 提升出来的 Turn（异常收口后的 steer）没有本地 run，snapshot 的 activeTurnId 是唯一事实来源。
    const snapshotRunning = this.store.getSnapshot().view.activeTurnId !== undefined;
    return {
      runActive: [...this.runtimes.values()].some((item) => item.runs.busy) || snapshotRunning,
      activeRunActive: (active?.runs.busy ?? false) || snapshotRunning,
      compactionActive: this.store.getSnapshot().compactionActive,
    };
  }

  /** 全量运行事实；活动会话也在内，由 store 决定是否展示。 */
  sessions(): readonly TuiSessionRuntimeFact[] {
    return [...this.runtimes.values()].map((runtime) => {
      const status: TuiSessionRunStatus = runtime.runs.cancellingRun
        ? "cancelling"
        : runtime.runs.busy
          ? "running"
          : "idle";
      return {
        conversationId: runtime.conversationId,
        status,
        queued: runtime.runs.prompts.filter((prompt) => prompt.status === "queued").length,
        ...(runtime.startedAt === undefined ? {} : { startedAt: runtime.startedAt }),
      };
    });
  }

  submit(text: string, images: readonly ImageAttachment[] = []): void {
    this.activeRuntime()?.runs.submit(text, images);
  }

  cancel(): boolean {
    const active = this.activeRuntime();
    if (active === undefined) return false;
    if (active.runs.cancel()) return true;
    // 本地队列已空但 agent 侧 Turn 仍在运行（例如异常收口后提升的 steer）：按 snapshot 取消。
    const turnId = this.store.getSnapshot().view.activeTurnId;
    if (turnId === undefined) return false;
    active.session.cancelTurn(turnId);
    return true;
  }

  /** 按会话取消；后台取消只影响自己的队列与 Turn，不改变活动相位。 */
  cancelSession(conversationId: string): boolean {
    const runtime = this.runtimes.get(conversationId);
    if (runtime === undefined) return false;
    if (runtime === this.activeRuntime()) return this.cancel();
    if (runtime.runs.cancel()) return true;
    return runtime.session.cancel();
  }

  async activate(conversationId: string): Promise<void> {
    if (this.activeSession?.currentConversationId === conversationId) return;
    if (this.store.getSnapshot().compactionActive) {
      throw new Error("正在压缩上下文，等压缩完成后再切换会话。");
    }
    const existing = this.runtimes.get(conversationId);
    if (existing !== undefined) {
      const snapshot = await existing.session.refresh();
      this.activeId = existing.conversationId;
      this.onConversationChange?.(existing.conversationId);
      this.store.switchConversation(snapshot);
      this.sync(existing);
      return;
    }
    const { runtime, snapshot } = await this.createRegisteredSession(conversationId);
    this.store.switchConversation(snapshot);
    this.sync(runtime);
  }

  /** 新建独立会话；旧 runtime 原样保留，后台 Turn 不受影响。 */
  async createNew(): Promise<void> {
    if (this.activeRuntime() === undefined) throw new Error("尚未配置模型。");
    if (this.store.getSnapshot().compactionActive) {
      throw new Error("正在压缩上下文，等压缩完成后再新建会话。");
    }
    const { runtime, snapshot } = await this.createRegisteredSession();
    this.store.reset(snapshot);
    this.sync(runtime);
  }

  /** 建立并注册一个独立 CodingSession；视图切换由调用方决定。 */
  private async createRegisteredSession(
    conversationId?: string,
  ): Promise<{ runtime: SessionRuntime; snapshot: ConversationSnapshot }> {
    const current = this.activeSession;
    if (current === undefined) throw new Error("尚未配置模型。");
    if (this.createSession === undefined) throw new Error("当前 TUI 未提供会话创建器");
    const token = await this.resolveAccessToken();
    const next = this.createSession(current.modelConfig, token, conversationId);
    const snapshot = await next.open();
    return { runtime: this.register(next), snapshot };
  }

  async delete(conversationId: string): Promise<ConversationSnapshot | undefined> {
    const target = this.runtimes.get(conversationId);
    if (target?.runs.busy) {
      throw new Error(`会话 ${conversationId} 正在运行或排队，先停止再删除。`);
    }
    const active = this.activeRuntime();
    if (active === undefined) throw new Error("尚未配置模型。");
    const previousId = active.session.currentConversationId;
    if (conversationId !== previousId) {
      // 后台/历史会话只转发宿主删除；不要求活动会话空闲，也不切换视图。
      await active.session.deleteConversation(conversationId);
      if (target !== undefined) {
        target.session.close();
        this.runtimes.delete(conversationId);
      }
      this.publishSessions();
      return undefined;
    }
    // 压缩附着在活动会话上，删除它会打断正在进行的压缩。
    if (this.store.getSnapshot().compactionActive) {
      throw new Error("正在压缩上下文，等压缩完成后再删除当前会话。");
    }
    if (active.runs.busy) {
      throw new Error("当前会话正在运行或排队，先执行 Esc 中断再删除会话。");
    }
    const next = await active.session.deleteSession(conversationId);
    if (next !== undefined) {
      this.runtimes.delete(previousId);
      active.conversationId = active.session.currentConversationId;
      this.runtimes.set(active.conversationId, active);
      this.activeId = active.conversationId;
      this.onConversationChange?.(active.conversationId);
    }
    this.publishSessions();
    return next;
  }

  /** 目标释放：关闭本目标全部会话；store 由下一个目标重新发布，不在这里清空。 */
  closeAll(): void {
    for (const runtime of this.runtimes.values()) runtime.session.close();
    this.runtimes.clear();
    this.activeId = undefined;
  }

  private activeRuntime(): SessionRuntime | undefined {
    if (this.activeId === undefined) return undefined;
    return this.runtimes.get(this.activeId);
  }

  private sync(runtime: SessionRuntime): void {
    // 连续运行只记录一次起点；排队变化不重置耗时。
    if (runtime.runs.busy) runtime.startedAt ??= Date.now();
    else runtime.startedAt = undefined;
    // 任何会话的队列变化都先发布运行事实，再只对活动会话更新 phase 与排队投影。
    this.publishSessions();
    if (runtime !== this.activeRuntime()) return;
    this.store.setQueuedPrompts(runtime.runs.prompts);
    if (runtime.runs.busy) {
      if (runtime.runs.cancellingRun) this.store.markCancelling();
      else this.store.beginRun();
      return;
    }
    this.store.finishRun();
  }

  private publishSessions(): void {
    this.store.setSessionRuntimes(this.sessions());
  }

  private reportFailure(runtime: SessionRuntime, error: unknown): void {
    if (runtime === this.activeRuntime()) {
      this.store.fail(messageOf(error));
      return;
    }
    this.store.noteSessionFailure(runtime.conversationId);
    this.store.notify({
      key: `run-error:${runtime.conversationId}`,
      text: `后台会话 ${runtime.conversationId} 发送失败：${messageOf(error)}`,
      tone: "error",
    });
  }

  private reportSteered(runtime: SessionRuntime): void {
    const text = "已插入当前回合，下一步生效。";
    if (runtime === this.activeRuntime()) {
      this.store.notify({ key: "steer", text, tone: "info" });
      return;
    }
    this.store.notify({
      key: `steer:${runtime.conversationId}`,
      text: `后台会话 ${runtime.conversationId}：${text}`,
      tone: "info",
    });
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}
