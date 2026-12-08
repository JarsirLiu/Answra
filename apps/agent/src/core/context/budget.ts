/** 上下文预算：全部判定都用输入 token 计算，不读取 store、prompt 或模型实现。 */
import type { ModelMessage, ToolSet } from "ai";

/**
 * 构造预算所需的模型输入能力与产品预留；数值均以 token 为单位。
 *
 * 厂商声明的总容量只在 `contextBudgetPolicyForModel` 里换算一次：
 * `maxInputTokens = 总容量 - 输出预留`。之后所有判定只使用 `inputLimit`、
 * `compactAt` 等输入侧数值，不再回到总容量。
 */
export interface ContextBudgetPolicy {
  /** 输入侧容量：模型允许进入请求的 token 上限（已扣掉输出预留）。 */
  maxInputTokens: number;
  /** 输出预留：只参与容量换算（`maxInputTokens = 总容量 - 预留`），不作为请求参数下发。 */
  outputReserveTokens: number;
  /** 估算误差、协议开销和 tokenizer 差异的保守预留。 */
  safetyTokens: number;
  /** 无法精确投影 system/tools 时的固定开销估算，也是校准起点。 */
  fixedOverheadTokens: number;
  /** 摘要压缩软触发点；必须低于 `inputLimit`。 */
  compactAt: number;
  /** 重复工具结果清理的触发点；本阶段只保留预算字段，不执行清理。 */
  pruneAt: number;
  /** 重复工具结果清理后的目标上下文。 */
  pruneTarget: number;
  /** 一次清理必须达到的最小净节省。 */
  minPruneSaving: number;
  /** 摘要压缩后的软目标；仍超限时先裁到该目标，再受输入硬上限约束。 */
  postCompactTarget: number;
  /** 压缩后仍以原始消息保留的最近用户消息总 token 预算。 */
  retainedUserTokens: number;
  /** 单次会话摘要允许占用的最大 token；超过时先缩短，再硬截断。 */
  summaryMaxTokens: number;
}

/** 解析后的输入上限与触发点；业务只消费这些派生值。 */
export interface ResolvedContextBudget {
  /** 模型总容量，仅用于展示；判定只用输入侧数值。 */
  modelCapacityTokens: number;
  maxInputTokens: number;
  outputReserveTokens: number;
  safetyTokens: number;
  fixedOverheadTokens: number;
  /** 允许进入模型的全部输入上限，包含 system、tools、历史和当前请求。 */
  inputLimit: number;
  /** 摘要压缩触发点；必须低于 `inputLimit`。 */
  compactAt: number;
  pruneAt: number;
  pruneTarget: number;
  minPruneSaving: number;
  postCompactTarget: number;
  retainedUserTokens: number;
  summaryMaxTokens: number;
}

const BASE_MODEL_CAPACITY_TOKENS = 256_000;
const BASE_MAX_OUTPUT_TOKENS = 20_000;
const BASE_SAFETY_TOKENS = 12_000;
const BASE_FIXED_OVERHEAD_TOKENS = 8_000;
const BASE_PRUNE_AT = 172_000;
const BASE_PRUNE_TARGET = 40_000;
const BASE_POST_COMPACT_TARGET = 16_000;
/** 硬上限之前保留的可发送空间；压缩失败时仍能发出一个低于 inputLimit 的请求。 */
const COMPACTION_TRIGGER_RATIO = 0.9;
/** 压缩后保留的最近用户消息占输入上限的比例。 */
const RETAINED_USER_MESSAGE_RATIO = 0.1;
const MIN_RETAINED_USER_MESSAGE_TOKENS = 512;
const MAX_RETAINED_USER_MESSAGE_TOKENS = 20_000;
/** 256k 容量的摘要 token 上限；ContextCompactor 的直接调用也以此为默认值。 */
export const DEFAULT_SUMMARY_MAX_TOKENS = 4_000;
const MIN_SUMMARY_MAX_TOKENS = 1_000;
/**
 * 单次工具输出的软目标（token）；与压缩后目标分开，避免保留用户消息抬高
 * postCompactTarget 时连带放大单个工具结果。WebFetch 等工具按此派生字符预算。
 */
export const DEFAULT_TOOL_OUTPUT_TARGET_TOKENS = BASE_POST_COMPACT_TARGET;

/**
 * 由厂商声明的模型总容量推导输入侧预算；256k 时得到首版基准值，
 * 小容量模型不会沿用固定 172k 触发点。总容量只在这里参与计算。
 */
export function contextBudgetPolicyForModel(modelCapacityTokens: number): ContextBudgetPolicy {
  assertPositiveInteger(modelCapacityTokens, "modelCapacityTokens");
  const scale = Math.min(1, modelCapacityTokens / BASE_MODEL_CAPACITY_TOKENS);
  const outputReserveTokens = Math.max(1, Math.floor(BASE_MAX_OUTPUT_TOKENS * scale));
  const safetyTokens = Math.max(0, Math.floor(BASE_SAFETY_TOKENS * scale));
  const fixedOverheadTokens = Math.max(0, Math.floor(BASE_FIXED_OVERHEAD_TOKENS * scale));
  const maxInputTokens = modelCapacityTokens - outputReserveTokens;
  if (maxInputTokens <= 0) throw new Error("模型总容量不足以预留输出 token");
  const inputLimit = maxInputTokens - safetyTokens - fixedOverheadTokens;
  if (inputLimit <= 0) throw new Error("输入预算不足以容纳安全余量与固定开销");
  const pruneAt = Math.max(
    1,
    Math.floor((modelCapacityTokens * BASE_PRUNE_AT) / BASE_MODEL_CAPACITY_TOKENS),
  );
  const pruneTarget = Math.max(
    0,
    Math.floor((modelCapacityTokens * BASE_PRUNE_TARGET) / BASE_MODEL_CAPACITY_TOKENS),
  );
  const retainedUserTokens = Math.min(
    MAX_RETAINED_USER_MESSAGE_TOKENS,
    Math.max(
      MIN_RETAINED_USER_MESSAGE_TOKENS,
      Math.floor(inputLimit * RETAINED_USER_MESSAGE_RATIO),
    ),
  );
  const summaryMaxTokens = Math.min(
    DEFAULT_SUMMARY_MAX_TOKENS,
    Math.max(MIN_SUMMARY_MAX_TOKENS, Math.floor(DEFAULT_SUMMARY_MAX_TOKENS * scale)),
  );
  return {
    maxInputTokens,
    outputReserveTokens,
    safetyTokens,
    fixedOverheadTokens,
    compactAt: Math.max(1, Math.floor(inputLimit * COMPACTION_TRIGGER_RATIO)),
    pruneAt,
    pruneTarget,
    minPruneSaving: Math.max(0, pruneAt - pruneTarget),
    // 压缩后至少要能放下保留用户消息、摘要与新摘要自身的边界，否则 trim 无可保留区间。
    postCompactTarget: Math.max(
      Math.floor((modelCapacityTokens * BASE_POST_COMPACT_TARGET) / BASE_MODEL_CAPACITY_TOKENS),
      retainedUserTokens + summaryMaxTokens + 1,
    ),
    retainedUserTokens,
    summaryMaxTokens,
  };
}

/** 256k 容量的基准预算；端点未声明总容量时使用。 */
export const DEFAULT_CONTEXT_BUDGET_POLICY = contextBudgetPolicyForModel(
  BASE_MODEL_CAPACITY_TOKENS,
);

/** 估算后的最终请求；system/tools 已包含在估算内，不重复加 fixedOverheadTokens。 */
export interface ContextModelRequest {
  system: string;
  messages: ModelMessage[];
  tools?: ToolSet;
}

export function resolveContextBudget(
  policy: ContextBudgetPolicy = DEFAULT_CONTEXT_BUDGET_POLICY,
): ResolvedContextBudget {
  assertPositiveInteger(policy.maxInputTokens, "maxInputTokens");
  assertPositiveInteger(policy.outputReserveTokens, "outputReserveTokens");
  assertNonNegativeInteger(policy.safetyTokens, "safetyTokens");
  assertNonNegativeInteger(policy.fixedOverheadTokens, "fixedOverheadTokens");
  assertPositiveInteger(policy.compactAt, "compactAt");
  assertPositiveInteger(policy.pruneAt, "pruneAt");
  assertNonNegativeInteger(policy.pruneTarget, "pruneTarget");
  assertNonNegativeInteger(policy.minPruneSaving, "minPruneSaving");
  assertPositiveInteger(policy.postCompactTarget, "postCompactTarget");
  assertPositiveInteger(policy.retainedUserTokens, "retainedUserTokens");
  assertPositiveInteger(policy.summaryMaxTokens, "summaryMaxTokens");

  const inputLimit = policy.maxInputTokens - policy.safetyTokens - policy.fixedOverheadTokens;
  if (inputLimit <= 0) throw new Error("输入预算不足以容纳安全余量与固定开销");

  if (policy.compactAt >= inputLimit) throw new Error("摘要压缩触发点必须低于输入上限");
  if (policy.pruneAt >= policy.compactAt)
    throw new Error("工具结果清理触发点必须低于摘要压缩触发点");
  if (policy.pruneTarget >= policy.pruneAt) throw new Error("工具结果清理目标必须低于触发点");
  if (policy.retainedUserTokens + policy.summaryMaxTokens >= inputLimit) {
    throw new Error("保留用户消息与摘要预算之和必须低于输入上限");
  }

  return {
    modelCapacityTokens: policy.maxInputTokens + policy.outputReserveTokens,
    maxInputTokens: policy.maxInputTokens,
    outputReserveTokens: policy.outputReserveTokens,
    safetyTokens: policy.safetyTokens,
    fixedOverheadTokens: policy.fixedOverheadTokens,
    inputLimit,
    compactAt: policy.compactAt,
    pruneAt: policy.pruneAt,
    pruneTarget: policy.pruneTarget,
    minPruneSaving: policy.minPruneSaving,
    postCompactTarget: Math.min(policy.postCompactTarget, inputLimit),
    retainedUserTokens: policy.retainedUserTokens,
    summaryMaxTokens: policy.summaryMaxTokens,
  };
}

/** 最终请求仍超过输入硬上限；调用方必须阻止发送，而不是静默截断。 */
export class ContextLimitExceededError extends Error {
  readonly estimatedTokens: number;
  readonly inputLimit: number;

  constructor({ estimatedTokens, inputLimit }: { estimatedTokens: number; inputLimit: number }) {
    super(`上下文估算 ${estimatedTokens} token，超过输入上限 ${inputLimit}`);
    this.name = "ContextLimitExceededError";
    this.estimatedTokens = estimatedTokens;
    this.inputLimit = inputLimit;
  }
}

function assertPositiveInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} 必须是正整数`);
}

function assertNonNegativeInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} 必须是非负整数`);
}
