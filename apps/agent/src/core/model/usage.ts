/**
 * AI SDK usage → 模型调用事实的唯一归一化入口。
 *
 * 只描述 provider 返回了什么：不读 store、不依赖上下文预算、不触发压缩。
 * 上下文模块只接收这里算出的数字，不 import `ModelUsage`。
 */
import type { AgentUsage } from "@answra/shared/schema";
import type { LanguageModelUsage } from "ai";

/** provider 对一次请求报告的用量明细；字段缺失表示端点没有报告，不用 0 伪造。 */
export interface ModelUsage {
  input?: {
    /** 总输入，已包含 cache 读取与写入；不要再叠加明细。 */
    total: number;
    noCache?: number;
    cacheRead?: number;
    cacheWrite?: number;
  };
  output?: {
    /** 总输出，已包含推理；不要再叠加明细。 */
    total: number;
    text?: number;
    reasoning?: number;
  };
  /** provider 报告的 input + output 总量。 */
  total?: number;
}

/** 把 AI SDK usage 归一化成领域事实；没有任何可用数字时返回 undefined。 */
export function normalizeModelUsage(usage: LanguageModelUsage | undefined): ModelUsage | undefined {
  if (usage === undefined) return undefined;
  const inputTokens = usage.inputTokens;
  const outputTokens = usage.outputTokens;
  if (inputTokens === undefined && outputTokens === undefined) return undefined;

  const input =
    inputTokens === undefined
      ? undefined
      : {
          total: inputTokens,
          ...(usage.inputTokenDetails?.noCacheTokens === undefined
            ? {}
            : { noCache: usage.inputTokenDetails.noCacheTokens }),
          ...(usage.inputTokenDetails?.cacheReadTokens === undefined
            ? {}
            : { cacheRead: usage.inputTokenDetails.cacheReadTokens }),
          ...(usage.inputTokenDetails?.cacheWriteTokens === undefined
            ? {}
            : { cacheWrite: usage.inputTokenDetails.cacheWriteTokens }),
        };
  const output =
    outputTokens === undefined
      ? undefined
      : {
          total: outputTokens,
          ...(usage.outputTokenDetails?.textTokens === undefined
            ? {}
            : { text: usage.outputTokenDetails.textTokens }),
          ...(usage.outputTokenDetails?.reasoningTokens === undefined
            ? {}
            : { reasoning: usage.outputTokenDetails.reasoningTokens }),
        };

  return {
    ...(input === undefined ? {} : { input }),
    ...(output === undefined ? {} : { output }),
    total: usage.totalTokens ?? (inputTokens ?? 0) + (outputTokens ?? 0),
  };
}

/** 当前请求真正占用的上下文输入量；不含输出。 */
export function contextInputTokens(usage: ModelUsage): number | undefined {
  return usage.input?.total;
}

/** 投影成跨进程事件 payload；字段缺失时省略，避免把 undefined 写进 schema。 */
export function toAgentUsage(usage: ModelUsage): AgentUsage {
  const input = usage.input;
  const output = usage.output;
  const inputTokenDetails =
    input === undefined
      ? undefined
      : compact({
          noCacheTokens: input.noCache,
          cacheReadTokens: input.cacheRead,
          cacheWriteTokens: input.cacheWrite,
        });
  const outputTokenDetails =
    output === undefined
      ? undefined
      : compact({
          textTokens: output.text,
          reasoningTokens: output.reasoning,
        });

  return compact({
    inputTokens: input?.total,
    outputTokens: output?.total,
    totalTokens: usage.total,
    inputTokenDetails:
      inputTokenDetails === undefined || Object.keys(inputTokenDetails).length === 0
        ? undefined
        : inputTokenDetails,
    outputTokenDetails:
      outputTokenDetails === undefined || Object.keys(outputTokenDetails).length === 0
        ? undefined
        : outputTokenDetails,
  }) as AgentUsage;
}

function compact<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== undefined),
  ) as unknown as T;
}
