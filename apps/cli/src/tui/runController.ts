/** TUI 会话运行编排：每会话复用 host 队列，活动会话投影到 view store。 */
import type { ConversationModelConfig, ConversationSnapshot } from "@answra/shared";
import type { ImageAttachment } from "../image/attachment";
import type { CodingSession } from "../session/codingSession";
import type { TuiSessionRunStatus, TuiSessionRuntimeFact } from "./app/sessionPresence";
import type { TuiViewStore } from "./app/viewStore";
import type { TuiRuntime } from "./commands/access";
import { type ResidentSessionFacts, ResidentSessions } from "./residentSessions";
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
  /**
   * 常驻会话软上限（含活动会话）；缺省表示不回收。
   * 远程目标不传：释放只能在 host 本机完成，远程协议没有对应命令。
   */
  readonly maxResidentSessions?: number;
}

export class TuiRunController {
  private readonly store: TuiViewStore;
  private readonly createSession?: TuiSessionFactory;
  private readonly resolveAccessToken: () => Promise<string | undefined>;
  private readonly onConversationChange?: (conversationId: string) => void;
  private readonly residents: ResidentSessions | undefined;
  private readonly runtimes = new Map<string, SessionRuntime>();
  private readonly unsubscribeStore: () => void;
  private activeId?: string;
  /** 驻留变更单飞队列：创建、回收与删除不在同一刻交叉。 */
  private residencyOrder: Promise<unknown> = Promise.resolve();

  constructor({
    store,
    createSession,
    resolveAccessToken,
    onConversationChange,
    maxResidentSessions,
  }: TuiRunControllerOptions) {
    this.store = store;
    this.createSession = createSession;
    this.resolveAccessToken = resolveAccessToken;
    this.onConversationChange = onConversationChange;
    this.residents =
      maxResidentSessions === undefined ? undefined : new ResidentSessions(maxResidentSessions);
    // steered 投影只能由 transcript 的 user 条目收口；store 是唯一能观察到帧落账的地方。
    this.unsubscribeStore = store.subscribe(() => this.reconcileSteeredPrompts());
  }

  get activeSession(): CodingSession | undefined {
    return this.activeRuntime()?.session;
  }

  register(next: CodingSession): SessionRuntime {
    const existing = this.runtimes.get(next.currentConversationId);
    if (existing !== undefined) {
      this.activateRuntime(existing);
      this.publishSessions();
      return existing;
    }
    let runtime: SessionRuntime;
    const runs = new SessionRunQueue({
      session: next,
      onChange: () => this.sync(runtime),
      onFailure: (error) => this.reportFailure(runtime, error),
    });
    runtime = {
      conversationId: next.currentConversationId,
      session: next,
      runs,
    };
    this.runtimes.set(runtime.conversationId, runtime);
    this.residents?.rememberModel(runtime.conversationId, next.modelConfig);
    this.activateRuntime(runtime);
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
    const active = this.activeRuntime();
    if (active === undefined) return;
    this.residents?.touch(active.conversationId);
    active.runs.submit(text, images);
  }

  cancel(): boolean {
    const active = this.activeRuntime();
    if (active === undefined) return false;
    const cancelled = active.runs.cancel();
    // 本地队列已空但 agent 侧 Turn 仍在运行（例如异常收口后提升的 steer）：按 snapshot 取消。
    const turnId = this.store.getSnapshot().view.activeTurnId;
    if (turnId === undefined) return cancelled.length > 0;
    if (!cancelled.includes(turnId)) active.session.cancelTurn(turnId);
    return true;
  }

  /** 按会话取消；后台取消只影响自己的队列与 Turn，不改变活动相位。 */
  cancelSession(conversationId: string): boolean {
    const runtime = this.runtimes.get(conversationId);
    if (runtime === undefined) return false;
    if (runtime === this.activeRuntime()) return this.cancel();
    if (runtime.runs.cancel().length > 0) return true;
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
      this.activateRuntime(existing);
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
  private createRegisteredSession(
    conversationId?: string,
  ): Promise<{ runtime: SessionRuntime; snapshot: ConversationSnapshot }> {
    return this.inResidencyOrder(async () => {
      const current = this.activeSession;
      if (current === undefined) throw new Error("尚未配置模型。");
      if (this.createSession === undefined) throw new Error("当前 TUI 未提供会话创建器");
      const token = await this.resolveAccessToken();
      await this.reclaimForCapacity(current);
      // 被回收过的会话重开时沿用原模型；从未驻留过的历史会话回退到当前模型。
      const remembered =
        conversationId === undefined ? undefined : this.residents?.modelOf(conversationId);
      const next = this.createSession(remembered ?? current.modelConfig, token, conversationId);
      const snapshot = await next.open();
      return { runtime: this.register(next), snapshot };
    });
  }

  /** 删除会话；与创建、回收串行，避免和驻留容量变更交叉。 */
  delete(conversationId: string): Promise<ConversationSnapshot | undefined> {
    return this.inResidencyOrder(() => this.deleteInOrder(conversationId));
  }

  private async deleteInOrder(conversationId: string): Promise<ConversationSnapshot | undefined> {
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
      this.residents?.forget(conversationId);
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
      this.residents?.forget(previousId);
      this.residents?.rememberModel(active.conversationId, active.session.modelConfig);
      this.activeId = active.conversationId;
      this.residents?.touch(active.conversationId);
      this.onConversationChange?.(active.conversationId);
    }
    this.publishSessions();
    return next;
  }

  /** 目标释放：关闭本目标全部会话；store 由下一个目标重新发布，不在这里清空。 */
  closeAll(): void {
    this.unsubscribeStore();
    for (const runtime of this.runtimes.values()) runtime.session.close();
    this.runtimes.clear();
    this.activeId = undefined;
    this.residents?.clear();
  }

  private activateRuntime(runtime: SessionRuntime): void {
    const previous = this.activeId;
    if (previous !== undefined && previous !== runtime.conversationId) {
      // 离开时刷新使用顺序：LRU 看的是最后一次真正使用，而不是最后一次打开。
      this.residents?.touch(previous);
    }
    this.activeId = runtime.conversationId;
    this.residents?.touch(runtime.conversationId);
    this.onConversationChange?.(runtime.conversationId);
  }

  /** 驻留变更串行化：创建、回收与删除不在同一刻交叉。 */
  private inResidencyOrder<T>(action: () => Promise<T>): Promise<T> {
    const run = this.residencyOrder.then(action, action);
    this.residencyOrder = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** 常驻容量检查：只在打开新会话前调用；没有候选时接受软超限。 */
  private async reclaimForCapacity(current: CodingSession): Promise<void> {
    const residents = this.residents;
    if (residents === undefined) return;
    const base = [...this.runtimes.values()].map((runtime) => ({
      conversationId: runtime.conversationId,
      presence: this.store.sessionPresence(runtime.conversationId),
      sessionBusy: runtime.session.busy,
      releasable: runtime.session.canRelease,
    }));
    const lookups = await Promise.allSettled(
      base.map((item) => current.findSession(item.conversationId)),
    );
    const facts: ResidentSessionFacts[] = base.map((item, index) => {
      const lookup = lookups[index];
      return {
        ...item,
        // 查不到摘要（含查询失败）按「没有历史」处理：不回收无法在列表里找回的会话。
        messageCount: lookup?.status === "fulfilled" ? lookup.value?.messageCount : undefined,
      };
    });
    for (const conversationId of residents.planReclaims(facts, this.activeId)) {
      const runtime = this.runtimes.get(conversationId);
      if (runtime !== undefined) await this.reclaim(runtime);
    }
    this.publishSessions();
  }

  /**
   * 回收一个已判定可回收的会话：先释放宿主运行时，再丢本地快照与驻留记录。
   *
   * 释放失败说明宿主状态不确定；保留该会话驻留，下一次打开时重新评估容量。
   */
  private async reclaim(runtime: SessionRuntime): Promise<void> {
    try {
      await runtime.session.release();
    } catch {
      return;
    }
    this.residents?.rememberModel(runtime.conversationId, runtime.session.modelConfig);
    runtime.session.close();
    this.runtimes.delete(runtime.conversationId);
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

  /** 把已落进 transcript 的 user 消息从 steered 投影里移除；没有待对账项时直接返回。 */
  private reconcileSteeredPrompts(): void {
    let hasSteered = false;
    for (const runtime of this.runtimes.values()) {
      if (runtime.runs.hasSteered) {
        hasSteered = true;
        break;
      }
    }
    if (!hasSteered) return;
    const view = this.store.getSnapshot().view;
    const delivered = new Set<string>();
    for (const message of view.messages) {
      if (message.role === "user") delivered.add(message.id);
    }
    for (const runtime of this.runtimes.values()) runtime.runs.settleDelivered(delivered);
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
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}
