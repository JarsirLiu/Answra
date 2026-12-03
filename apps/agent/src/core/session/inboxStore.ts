/** 输入收件箱的持久化端口：只存 pending，不写 transcript、不创建 Turn。 */
import type { PendingInput, PendingInputDraft, SessionInputDelivery } from "@answra/shared/schema";

/**
 * 收件箱不变量：
 * - `seq` 在同一会话内按接纳顺序单调递增，只由存储层分配；
 * - 读取 pending 不删除，确认投递（已写 user 条目）后才删除；
 * - 取消只删除行，不产生任何 transcript 事实。
 *
 * 消费方必须先写 transcript、再 `complete`：顺序反过来会在写条目失败时丢消息。
 */
export interface SessionInboxStore {
  /** 初始化会话收件箱；会话不存在时 fail-closed。 */
  create(sessionId: string): Promise<void>;
  /** 接纳一条输入；返回带 `seq` 的 pending 行。 */
  admit(input: PendingInputDraft): Promise<PendingInput>;
  /** 按接纳顺序列出未投递输入。 */
  list(sessionId: string): Promise<readonly PendingInput[]>;
  /** 读取指定活动 Turn 的全部 steer（按接纳顺序），不删除；落账后必须 `complete`。 */
  listSteers(sessionId: string, turnId: string): Promise<readonly PendingInput[]>;
  /** 读取队首 queue 输入，不删除；创建 Turn 并写入 user 条目后必须 `complete`。 */
  peekQueue(sessionId: string): Promise<PendingInput | undefined>;
  /** 投递完成确认：删除已写入 transcript 的输入；与取消共用删除语义，但不是取消。 */
  complete(sessionId: string, inputIds: readonly string[]): Promise<void>;
  /** 取消单条 pending。 */
  cancel(sessionId: string, inputId: string): Promise<void>;
  /** 取消会话的全部 pending；取消活动 Turn 或清空会话时使用。 */
  cancelAll(sessionId: string): Promise<void>;
  /**
   * 把一条 pending steer 改挂为下一个新 Turn 的输入（idle 边界）。
   *
   * 只在 Turn 已经结束、这条 steer 不可能再投递进原 Turn 时使用：崩溃恢复，
   * 或异常收口（写条目失败、step 抛错）。正常收口由 `trySeal` 闸门保证没有剩余 steer。
   */
  promoteAsTurn(sessionId: string, inputId: string): Promise<void>;
  /** 未投递输入数量；按投递语义过滤时只数该语义。 */
  count(sessionId: string, delivery?: SessionInputDelivery): Promise<number>;
  /** 清空会话的收件箱；会话行本身保留。 */
  clear(sessionId: string): Promise<void>;
}
