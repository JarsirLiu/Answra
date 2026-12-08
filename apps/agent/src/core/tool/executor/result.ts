/** 工具执行内部错误与失败结果工厂；不写事件，也不决定 AI SDK 如何呈现错误。 */
import type { ToolFailure, ToolFailureCode } from "../contracts";

export class ToolExecutionError extends Error {
  constructor(
    readonly code: ToolFailureCode,
    message: string,
  ) {
    super(message);
    this.name = "ToolExecutionError";
  }
}

/**
 * 工具 `execute` 没有返回 `ModelToolExecution`：宿主或测试绕过了 `createAuthorizedToolSet`。
 * 这种结果没有经过结果预算，也没有模型可见文本；继续执行会把空内容写进 transcript，
 * 并让后续请求从原始输出重建上下文。按契约错误向上抛，不降级成成功。
 */
export class ToolExecutionContractError extends Error {
  constructor(readonly toolName: string) {
    super(`工具 ${toolName} 的 execute 未返回 ModelToolExecution`);
    this.name = "ToolExecutionContractError";
  }
}

export function toFailure(code: ToolFailureCode, message: string, startedAt: number): ToolFailure {
  return {
    success: false,
    error: { code, message },
    modelContent: `工具调用失败（${code}）：${message}`,
    durationMs: Date.now() - startedAt,
  };
}
