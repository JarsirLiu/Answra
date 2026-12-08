/** Session/Turn/Step 运行时的内部契约；不包含领域 prompt、工具或持久化实现。 */
import type {
  AgentFinishReason,
  AgentStreamEvent,
  AgentUsage,
  ConversationMessage,
  ManualCompactionResult,
  SessionInputDelivery,
  StepOutcome,
  TurnFinishReason,
  TurnOutcome,
  TurnSource,
  TurnStatus,
} from "@answra/shared/schema";

declare const sessionIdBrand: unique symbol;
declare const turnIdBrand: unique symbol;
declare const stepIdBrand: unique symbol;

export type SessionId = string & { readonly [sessionIdBrand]: true };
export type TurnId = string & { readonly [turnIdBrand]: true };
export type StepId = string & { readonly [stepIdBrand]: true };

/** 只允许运行时和仓储入口创建 branded ID；模型不能提供任意 ID。 */
export function sessionId(value: string): SessionId {
  return requireId(value, "会话 ID") as SessionId;
}

export function turnId(value: string): TurnId {
  return requireId(value, "Turn ID") as TurnId;
}

export function stepId(value: string): StepId {
  return requireId(value, "Step ID") as StepId;
}

/** 每次 Turn 的运行时依赖；只存在内存，不进入条目，也不跨进程持久化。 */
export interface TurnRunContext {
  /** 解析当前 Turn 的模型访问令牌；恢复时必须由宿主重新注入。 */
  getAccessToken: () => Promise<string>;
}

export interface TurnSubmission {
  sessionId: SessionId;
  source: TurnSource;
  agentId: string;
  /** 用户输入；opening/reply 等无新用户消息的 Turn 可以缺省。 */
  input?: ConversationMessage;
  /**
   * 活动 Turn 时的投递语义；缺省保留旧的「新建排队 Turn」行为。
   * `steer` 插入当前 Turn 的下一个 step，`queue` 等当前 Turn 收口后作为新 Turn 启动。
   */
  delivery?: SessionInputDelivery;
  /** 本次提交专属的运行时依赖；不会被写入事件或投影。 */
  runtime: TurnRunContext;
}

export type TurnSubmissionResult =
  | {
      status: "started";
      turnId: TurnId;
      /** 当前 Turn 首条 assistant 消息 id；renderer 以此作为 runId 与取消键。 */
      messageId: string;
      position: 0;
    }
  | {
      status: "queued";
      turnId: TurnId;
      /** 正整数：仍在队列中的位置。assistant 消息尚未分配。 */
      position: number;
    }
  | {
      /** 输入已进入当前活动 Turn 的收件箱，没有创建新 Turn，也没有新的 assistant 消息。 */
      status: "steered";
      turnId: TurnId;
      position: 0;
    };

export interface CancelTurnOptions {
  /** 取消活动 Turn 时同时清空 queued Turn；默认保留队列。 */
  cancelQueued?: boolean;
}

export interface TurnStart {
  sessionId: SessionId;
  turnId: TurnId;
  source: TurnSource;
  agentId: string;
  /** 当前 Bot 首条 assistant 消息 id；由宿主注入的工厂生成，Scheduler 写入 turn-started。 */
  messageId: string;
  /** 用户输入；opening/reply 等无新用户消息的 Turn 可以缺省。 */
  input?: ConversationMessage;
}

export interface TurnProjection {
  sessionId: SessionId;
  turnId: TurnId;
  source: TurnSource;
  status: TurnStatus;
  agentId: string;
  activeAgentId?: string;
  input?: ConversationMessage;
  assistantMessageIds: readonly string[];
  handoffCount: number;
  finishReason?: TurnFinishReason;
  errorText?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}

/** 运行状态只存在内存；重启后从条目还原 Turn 与待续跑队列。 */
export interface SessionProjection {
  sessionId: SessionId;
  /** 会话已写入的最后一个条目 `seq`。 */
  sequence: number;
  turns: readonly TurnProjection[];
  queue: readonly TurnId[];
  activeTurnId?: TurnId;
}

/** 崩溃恢复只补写缺失的收口条目，并把可续跑的 Turn 交回 Scheduler。 */
export interface SessionRecoveryPlan {
  closedTurnIds: readonly TurnId[];
  pendingTurnIds: readonly TurnId[];
}

export interface TurnFinish {
  turnId: TurnId;
  outcome: TurnOutcome;
  reason?: TurnFinishReason;
  errorText?: string;
  /** 本轮执行过的 step 数；由 TurnExecutor 统计，turn-end 直接落库。 */
  steps?: number;
  /** 最后一步 provider 的终因与用量；没有 step 时缺省。 */
  finishReason?: AgentFinishReason;
  usage?: AgentUsage;
  durationMs?: number;
}

/** 当前 Bot 在 step 正常结束后请求交接；交接不是新 Turn。 */
export interface TurnHandoff {
  toAgentId: string;
  task: string;
}

/**
 * 目标 Bot 的交接输入事实；上一位 Bot 的回复正文由 transcript 按
 * `sourceMessageId` 提供，不在 StepStart 中复制。
 */
export interface StepHandoff {
  fromAgentId: string;
  task: string;
  sourceMessageId: string;
}

/** StepRunner 只能写模型流事件；step-* 与 usage 由 SessionStepExecutor 独占。 */
export interface StepEventSink {
  /** live-only 增量由宿主实时消费；实现只持久化结算条目。 */
  append(event: AgentStreamEvent): Promise<void>;
  /** 等待已排队的条目写入；live-only 增量不在此等待。 */
  flush(): Promise<void>;
}

/** Step 事件漏斗：实现必须先写内存视图，再按需落条目；不改变 Turn 状态。 */
export interface StepEventRecorder {
  append(step: StepStart, event: AgentStreamEvent): Promise<void>;
}

/** Bot→Bot 交接的写入输入；消息 id 由 TurnExecutor 分配。 */
export interface StoredHandoff {
  turnId: TurnId;
  fromAgentId: string;
  toAgentId: string;
  task: string;
  /** 交接前最后一条 assistant 消息 id。 */
  sourceMessageId: string;
  /** 交接目标 Bot 的新 assistant 消息 id。 */
  nextMessageId: string;
}

/** Scheduler/TurnExecutor 唯一的事实写入面；实现负责条目、内存视图与帧广播。 */
export interface TurnRecorder {
  /** 提交即写 user 条目；此时不进入内存视图，也不置 open_turn_id。 */
  recordUserMessage(
    sessionId: SessionId,
    message: ConversationMessage,
    turnId: TurnId,
  ): Promise<void>;
  /** 活动 Turn 内插入用户输入：同时写内存视图与 user 条目，不改变活动 Turn。 */
  recordSteer(sessionId: SessionId, message: ConversationMessage, turnId: TurnId): Promise<void>;
  /**
   * steer 投递后为后续 step 开新的 assistant 消息：先收口旧消息，再在 steer
   * 用户消息之后追加新占位，保证多 step 的模型上下文顺序不交叉。
   */
  beginSteeredAssistant(
    sessionId: SessionId,
    previousMessageId: string,
    nextMessageId: string,
    authorAgentId: string,
  ): Promise<void>;
  /** Turn 真正开始：内存占位 + 置 open_turn_id。 */
  beginTurn(sessionId: SessionId, turn: TurnStart): Promise<void>;
  /** 收口 Turn：补未结算 part、写 turn-end、清 open_turn_id。 */
  finishTurn(sessionId: SessionId, turnId: TurnId, finish: TurnFinish): Promise<void>;
  /** 排队 Turn 被取消：只写 turn-end{interrupted, cancelled}。 */
  cancelQueuedTurn(sessionId: SessionId, turn: TurnStart): Promise<void>;
  recordHandoff(sessionId: SessionId, handoff: StoredHandoff): Promise<void>;
  /** 已写入的最后一条条目 `seq`；Scheduler 用它推进快照游标。 */
  lastSeq(sessionId: SessionId): Promise<number>;
}

/** StepRunner 的运行时上下文；目标 Bot 的 prompt 由领域适配器按 agentId 解析。 */
export interface StepRunContext {
  events: StepEventSink;
  /** 当前 Turn 的运行时依赖；同一 Turn 的所有 step 共享，不落条目。 */
  runtime: TurnRunContext;
}

/** 一次 provider 请求及其工具执行的输入；不包含领域 prompt 或工具实现。 */
export interface StepStart {
  sessionId: SessionId;
  turnId: TurnId;
  stepId: StepId;
  /** Turn 内从 0 开始的 step 序号；只表达顺序，不因 steer 重置。 */
  index: number;
  /**
   * 距上一次输入投递（Turn 开始或 steer 插入）的 step 序号。
   * 领域层用它执行「工具步额度」，新输入投递后从 0 重新计算。
   */
  toolStepIndex: number;
  agentId: string;
  /** Turn 的提交来源；领域用它区分 opening 与 reply，不从消息或运行状态推演。 */
  source: TurnSource;
  modelId?: string;
  /** 当前 Bot 回复的 assistant 消息 id；同一 Bot 的多个 step 复用。 */
  messageId: string;
  /** Turn 的用户输入；无用户消息的 Turn 可以缺省。StepRunner 用它构建领域输入。 */
  input?: ConversationMessage;
  /** 同一目标 Bot 的所有 step 共享同一份交接输入。 */
  handoff?: StepHandoff;
}

/**
 * Step 失败的可观察归因；缺省由 TurnExecutor 按 finishReason 推导。
 * 词汇唯一来源是 shared 的 `TurnFinishReason`，这里只允许能由 Step 产生的子集。
 */
export type StepFailureReason = Extract<TurnFinishReason, "context-exhausted" | "output-truncated">;

/** StepExecutor 的完成结果；handoff 只由 TurnExecutor 消费。 */
export interface StepResult {
  stepId: StepId;
  outcome: StepOutcome;
  finishReason?: AgentFinishReason;
  /** 项目级、已完成的恢复动作要求 Turn 创建新 Step 继续执行。 */
  continuation?: "context-recovered";
  usage?: AgentUsage;
  errorText?: string;
  /** 失败原因；`context-exhausted` 表示请求无法再缩小，`output-truncated` 表示模型输出被上限截断。 */
  failureReason?: StepFailureReason;
  handoff?: TurnHandoff;
}

/** 一次 provider 请求与工具执行的端口；独占 step-* 与 usage，模型流事件经 StepEventSink 写入，不能改 Turn 状态。 */
export interface StepExecutor {
  run(step: StepStart, runtime: TurnRunContext, signal: AbortSignal): Promise<StepResult>;
}

/**
 * 单次 provider 请求的输入 token。
 *
 * 项目 Step 是一次逻辑模型请求；此字段只报告这次请求的输入 token，
 * Turn usage anchor 使用首个成功报告 usage 的请求作估算校准。
 */
export interface StepRequestTokens {
  firstInputTokens?: number;
}

/**
 * 真实 provider/工具执行器返回的事实；step 事件由 SessionStepExecutor 统一写。
 * handoff 目标必须由宿主在返回前校验可见性；TurnExecutor 只做非空与自交接校验。
 */
export interface StepRunnerResult {
  outcome: StepOutcome;
  finishReason?: AgentFinishReason;
  /** 项目级、已完成的恢复动作要求 Turn 创建新 Step 继续执行。 */
  continuation?: "context-recovered";
  usage?: AgentUsage;
  /** provider 逐请求的输入量；缺失表示这条链路没有报告，不推演。 */
  requestTokens?: StepRequestTokens;
  errorText?: string;
  /** 失败原因；`context-exhausted` 表示请求无法再缩小，`output-truncated` 表示模型输出被上限截断。 */
  failureReason?: StepFailureReason;
  handoff?: TurnHandoff;
}

export interface StepRunner {
  run(step: StepStart, context: StepRunContext, signal: AbortSignal): Promise<StepRunnerResult>;
}

/**
 * TurnExecutor 在 step 循环里唯一能触碰收件箱的入口。
 *
 * 实现必须与 Scheduler 的接纳/取消共用同一个串行点，否则「读取 steer」与
 * 「写入 user 条目」之间会插进取消，取消后仍往 transcript 写消息。
 */
export interface TurnSteerPort {
  /** 取走并投递当前 Turn 的 steer（写 transcript 后删行）；没有待投递输入时返回 false。 */
  consumeSteers(turnId: TurnId): Promise<boolean>;
  /**
   * 收口前封闭 Turn：没有未投递 steer 时返回 true 并拒绝后续插入；
   * 返回 false 表示仍有 steer，执行器必须继续 step 而不是返回终态。
   */
  trySeal(turnId: TurnId): Promise<boolean>;
}

/** 一轮问答的执行端口；终态由 Scheduler 写入，执行器只返回结果。 */
export interface TurnExecutor {
  run(
    turn: TurnStart,
    runtime: TurnRunContext,
    signal: AbortSignal,
    steer?: TurnSteerPort,
  ): Promise<TurnFinish>;
}

export interface SessionCompactionRequest {
  sessionId: SessionId;
  operationId: string;
  instructions?: string;
}

/** 手动压缩的执行端口；事件与 checkpoint 由实现写入，Scheduler 只排序。 */
export interface SessionCompactor {
  compact(request: SessionCompactionRequest, signal: AbortSignal): Promise<ManualCompactionResult>;
}

function requireId(value: string, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} 不能为空`);
  return value;
}
