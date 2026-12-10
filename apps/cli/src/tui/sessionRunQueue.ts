/** TUI 单会话运行队列：把提交 turn 映射到 host 队列，管理取消代际；不读写 Ink 或 view store。 */
import type { ConversationSendResult } from "@answra/shared";
import type { ImageAttachment } from "../image/attachment";
import type { CodingSession } from "../session/codingSession";
import type { TuiQueuedPrompt } from "./app/viewStore";

interface QueuedTurn {
  readonly id: string;
  readonly text: string;
  readonly images: readonly ImageAttachment[];
  readonly generation: number;
  started: boolean;
}

interface SteeredPrompt {
  readonly id: string;
  readonly text: string;
  readonly images: readonly ImageAttachment[];
  /** 输入所属的活动 Turn；取消时即使没有本地 run 也要能定位。 */
  readonly turnId: string;
  /** 投递后 transcript 中 user 消息的 id；旧版远端 host 可能缺省。 */
  readonly messageId?: string;
}

export interface SessionRunQueueOptions {
  readonly session: CodingSession;
  readonly onChange: () => void;
  readonly onFailure: (error: unknown) => void;
}

export class SessionRunQueue {
  private readonly session: CodingSession;
  private readonly onChange: () => void;
  private readonly onFailure: (error: unknown) => void;
  private readonly turns: QueuedTurn[] = [];
  /** 已插入活动 Turn、但还没在 transcript 落账的输入；不代表本地 run。 */
  private readonly steered: SteeredPrompt[] = [];
  private readonly sendingIds = new Set<string>();
  private inFlight = 0;
  private activeTurnId?: string;
  private cancelling = false;
  private cancelVersion = 0;
  private sequence = 0;

  constructor({ session, onChange, onFailure }: SessionRunQueueOptions) {
    this.session = session;
    this.onChange = onChange;
    this.onFailure = onFailure;
  }

  get busy(): boolean {
    return this.inFlight > 0 || this.turns.length > 0;
  }

  get cancellingRun(): boolean {
    return this.cancelling;
  }

  get hasSteered(): boolean {
    return this.steered.length > 0;
  }

  get prompts(): readonly TuiQueuedPrompt[] {
    return [
      ...this.turns.map((turn) => ({
        id: turn.id,
        text: turn.text,
        imageCount: turn.images.length,
        status: this.sendingIds.has(turn.id) ? ("sending" as const) : ("queued" as const),
      })),
      ...this.steered.map((prompt) => ({
        id: prompt.id,
        text: prompt.text,
        imageCount: prompt.images.length,
        status: "steered" as const,
      })),
    ];
  }

  submit(text: string, images: readonly ImageAttachment[] = []): void {
    if (text.trim().length === 0 && images.length === 0) return;
    this.turns.push({
      id: `queued-prompt-${++this.sequence}`,
      text,
      images,
      generation: this.cancelVersion,
      started: false,
    });
    this.notify();
    if (!this.cancelling) this.startQueued();
  }

  /** 取消本地队列与 steered 投影；返回已经定位并取消的 Turn，供上层补齐快照 Turn。 */
  cancel(): readonly string[] {
    if (!this.busy && this.steered.length === 0) return [];
    this.cancelVersion += 1;
    const turnIds = new Set(this.steered.map((prompt) => prompt.turnId));
    this.turns.length = 0;
    this.steered.length = 0;
    this.sendingIds.clear();
    this.cancelling = this.inFlight > 0;
    this.notify();
    if (this.activeTurnId !== undefined) turnIds.add(this.activeTurnId);
    for (const turnId of turnIds) this.session.cancelTurn(turnId);
    return [...turnIds];
  }

  /** transcript 已出现对应 user 消息：移除本地 steered 投影。 */
  settleDelivered(messageIds: ReadonlySet<string>): void {
    let changed = false;
    for (let index = this.steered.length - 1; index >= 0; index -= 1) {
      const prompt = this.steered[index];
      if (prompt?.messageId === undefined || !messageIds.has(prompt.messageId)) continue;
      this.steered.splice(index, 1);
      changed = true;
    }
    if (changed) this.notify();
  }

  /** 旧版远端 host 不返回 messageId：Turn 空闲后无法再对账，只能清掉投影。 */
  settleUnidentified(): void {
    if (!this.steered.some((prompt) => prompt.messageId === undefined)) return;
    const identified = this.steered.filter((prompt) => prompt.messageId !== undefined);
    this.steered.length = 0;
    this.steered.push(...identified);
    this.notify();
  }

  private notify(): void {
    this.onChange();
  }

  private startQueued(): void {
    if (this.cancelling) return;
    for (const turn of [...this.turns]) {
      if (turn.started) continue;
      turn.started = true;
      void this.runTurn(turn);
    }
  }

  private async runTurn(turn: QueuedTurn): Promise<void> {
    this.inFlight += 1;
    this.sendingIds.add(turn.id);
    this.notify();
    let turnId: string | undefined;
    try {
      const accepted = await this.session.enqueue(turn.text, turn.images);
      this.sendingIds.delete(turn.id);
      this.notify();
      if (turn.generation !== this.cancelVersion) {
        await this.discardAccepted(accepted);
        return;
      }
      if (accepted.status === "steered") {
        // 已插入当前 Turn：不新建本地 run，原 Turn 的等待者继续负责收口。
        // 保留正文投影，直到下一步投递后 transcript 出现这条 user 消息。
        this.removeTurn(turn);
        this.steered.push({
          id: turn.id,
          text: turn.text,
          images: turn.images,
          turnId: accepted.turnId,
          ...(accepted.messageId === undefined ? {} : { messageId: accepted.messageId }),
        });
        this.notify();
        return;
      }
      turnId = accepted.status === "started" ? accepted.turnId : await this.waitForStart(accepted);
      if (turn.generation !== this.cancelVersion) {
        if (turnId !== undefined) this.session.cancelTurn(turnId);
        return;
      }
      this.removeTurn(turn);
      this.activeTurnId = turnId;
      this.notify();
      await this.session.wait(turnId);
    } catch (error) {
      if (turn.generation === this.cancelVersion) {
        this.removeTurn(turn);
        this.onFailure(error);
      }
    } finally {
      this.inFlight -= 1;
      this.sendingIds.delete(turn.id);
      if (this.activeTurnId === turnId) this.activeTurnId = undefined;
      if (this.cancelling && this.inFlight === 0) this.cancelling = false;
      if (!this.busy) this.settleUnidentified();
      this.notify();
      this.startQueued();
    }
  }

  private async waitForStart(accepted: Extract<ConversationSendResult, { status: "queued" }>) {
    const started = await this.session.waitForQueueStart(accepted.queueId);
    return started.turnId;
  }

  private async discardAccepted(accepted: ConversationSendResult): Promise<void> {
    // steer 在取消活动 Turn 时随收件箱一起丢弃；没有可单独取消的本地 Turn。
    if (accepted.status === "steered") return;
    if (accepted.status === "started") {
      this.session.cancelTurn(accepted.turnId);
      return;
    }
    try {
      const started = await this.session.waitForQueueStart(accepted.queueId);
      this.session.cancelTurn(started.turnId);
    } catch {
      return;
    }
  }

  private removeTurn(turn: QueuedTurn): void {
    const index = this.turns.indexOf(turn);
    if (index >= 0) this.turns.splice(index, 1);
  }
}
