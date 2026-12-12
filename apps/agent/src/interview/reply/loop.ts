/**
 * 面试语音的回复状态机：持有当前回复 Turn，负责结算后启动回复。
 * 它不碰采集、VAD、ASR、模型或传输；这些只经端口注入。
 *
 * 语音开口只进入 ASR 链路；确认的 turn 才会通过端口中断当前回复，
 * 写入 transcript 并启动下一次回复。
 */
import type { CommittedInterviewTurn } from "../contracts";

export interface InterviewReplyPorts {
  /** 先把已结算的语音轮写成 user 消息，再交给事件投影。 */
  appendUserTurn(
    conversationId: string,
    turns: readonly CommittedInterviewTurn[],
    text: string,
  ): Promise<void>;
  /** 回复最后一条 user 消息；返回 Turn 身份。 */
  startReply(conversationId: string): Promise<{ turnId: string }>;
  cancelReply(conversationId: string, turnId: string): void;
  /** Turn 落账完成信号，成功与 interrupted 都必须 resolve。 */
  waitForReply(conversationId: string, turnId: string): Promise<void>;
  onError(stage: "append" | "reply", error: unknown): void;
}

export interface InterviewReplyLoopOptions {
  ports: InterviewReplyPorts;
}

interface ActiveReply {
  readonly conversationId: string;
  readonly turnId: string;
  readonly done: Promise<void>;
}

export class InterviewReplyLoop {
  private readonly ports: InterviewReplyPorts;
  private active?: ActiveReply;
  private queue: Promise<void> = Promise.resolve();
  private stopped = false;
  /** 每次会话 start/stop 递增；用于淘汰上一场会话尚未落账的结算。 */
  private sessionEpoch = 0;
  constructor(options: InterviewReplyLoopOptions) {
    this.ports = options.ports;
  }

  /** 新会话开始；只有 host 的组合点调用。 */
  start(): void {
    this.stopped = false;
    this.sessionEpoch += 1;
  }

  /**
   * 采纳一个由宿主显式启动的 Turn（例如开场）：它同样是「当前回复」，
   * 用户开口时必须先被中断，再写入 user 消息，否则 append 会撞上活动 Turn。
   */
  track(conversationId: string, turnId: string, done: Promise<void>): void {
    this.adopt({ conversationId, turnId, done });
  }

  /** 一轮语音结算：确认后排队写入 user 消息，再启动回复。 */
  turnSettled(
    conversationId: string,
    turns: readonly CommittedInterviewTurn[],
    text: string,
  ): Promise<void> {
    const sessionEpoch = this.sessionEpoch;
    const task = this.queue.then(() => this.settle(conversationId, turns, text, sessionEpoch));
    // 队列本身必须继续接收后续轮次；错误已经经 onError 报出。
    this.queue = task.catch(() => undefined);
    return task;
  }

  /**
   * 开口打断：立即取消当前回复，但不等 Turn 收口。
   *
   * 与 `settle()` 里的 `interruptActive()` 不同：打断发生在 VAD onset，用户还在说话，
   * 不能阻塞后续 settle；已取消 Turn 的落账仍由 adopt 的完成观察负责。
   * 返回是否真的取消了当前回复。
   */
  interruptNow(conversationId: string): boolean {
    const active = this.active;
    if (!active || active.conversationId !== conversationId) return false;
    this.active = undefined;
    this.ports.cancelReply(active.conversationId, active.turnId);
    return true;
  }

  /** 停止会话：取消在途回复，但让已排队的 turn 仍然落账。 */
  async stop(): Promise<void> {
    this.stopped = true;
    this.sessionEpoch += 1;
    await this.cancelActive();
    await this.queue.catch(() => undefined);
  }

  private async settle(
    conversationId: string,
    turns: readonly CommittedInterviewTurn[],
    text: string,
    sessionEpoch: number,
  ): Promise<void> {
    await this.interruptActive();
    try {
      await this.ports.appendUserTurn(conversationId, turns, text);
    } catch (error) {
      this.ports.onError("append", error);
      return;
    }
    // 停止或切换到新会话期间只保留用户消息，不再产生新的回复。
    if (this.stopped || sessionEpoch !== this.sessionEpoch) return;
    await this.startReply(conversationId, sessionEpoch);
  }

  private async startReply(conversationId: string, sessionEpoch: number): Promise<void> {
    try {
      const { turnId } = await this.ports.startReply(conversationId);
      const active: ActiveReply = {
        conversationId,
        turnId,
        done: this.ports.waitForReply(conversationId, turnId),
      };
      this.adopt(active);
      // startReply 可能等待令牌；会话停止或切换期间得到的迟到 Turn 仍需取消。
      if (this.stopped || sessionEpoch !== this.sessionEpoch)
        this.ports.cancelReply(conversationId, turnId);
    } catch (error) {
      this.ports.onError("reply", error);
    }
  }

  /** 当前回复的唯一入口：登记后由完成信号自动清空，失败只报告一次。 */
  private adopt(active: ActiveReply): void {
    this.active = active;
    void active.done
      .then(() => {
        if (this.active === active) this.active = undefined;
      })
      .catch((error: unknown) => {
        if (this.active === active) this.active = undefined;
        this.ports.onError("reply", error);
      });
  }

  private async interruptActive(): Promise<void> {
    const active = this.active;
    if (!active) return;
    this.active = undefined;
    this.ports.cancelReply(active.conversationId, active.turnId);
    try {
      await active.done;
    } catch (error) {
      this.ports.onError("reply", error);
    }
  }

  private async cancelActive(): Promise<void> {
    const active = this.active;
    if (!active) return;
    this.active = undefined;
    this.ports.cancelReply(active.conversationId, active.turnId);
    try {
      await active.done;
    } catch (error) {
      this.ports.onError("reply", error);
    }
  }
}
