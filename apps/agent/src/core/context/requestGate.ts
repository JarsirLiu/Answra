/** 发送前的最后预算断言：只读请求，不压缩、不裁剪，也不读写状态。 */
import {
  ContextLimitExceededError,
  type ContextModelRequest,
  contextBudgetPolicyForModel,
  type ResolvedContextBudget,
  resolveContextBudget,
} from "./budget";
import { estimateContextRequestTokens } from "./tokenEstimate";

export interface RequestGate {
  assertWithinLimit(request: ContextModelRequest): void;
}

/** 唯一断言实现：估算仍 `>= inputLimit` 就拒绝发送，而不是静默截断。 */
export function assertRequestWithinLimit(
  request: ContextModelRequest,
  budget: ResolvedContextBudget,
): void {
  const estimatedTokens = estimateContextRequestTokens(request);
  if (estimatedTokens >= budget.inputLimit) {
    throw new ContextLimitExceededError({
      estimatedTokens,
      inputLimit: budget.inputLimit,
    });
  }
}

/** 无历史的一次性请求（如 answer）使用；输入预算按当前端点的总容量推导。 */
export class RequestBudgetGate implements RequestGate {
  constructor(private readonly modelCapacityTokens: () => number | undefined) {}

  assertWithinLimit(request: ContextModelRequest): void {
    const modelCapacityTokens = this.modelCapacityTokens();
    const budget =
      modelCapacityTokens === undefined
        ? resolveContextBudget()
        : resolveContextBudget(contextBudgetPolicyForModel(modelCapacityTokens));
    assertRequestWithinLimit(request, budget);
  }
}
