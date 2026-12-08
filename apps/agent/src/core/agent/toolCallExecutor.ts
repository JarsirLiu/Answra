/** 执行单次模型响应中的已授权工具调用；不发起模型请求或决定 Turn 是否继续。 */
import type { AgentStreamEvent } from "@answra/shared/schema";
import type { ModelMessage, ToolSet } from "ai";
import type { StepEventSink } from "../session/contracts";
import {
  isModelToolExecution,
  type ModelToolCall,
  type ModelToolExecution,
  resolveToolCall,
  ToolExecutionContractError,
} from "../tool";

export interface ToolCallExecutionOptions {
  tools: ToolSet | undefined;
  calls: readonly ModelToolCall[];
  messages: ModelMessage[];
  signal: AbortSignal;
  events: StepEventSink;
  flushOutput: () => Promise<void>;
}

export async function executeModelToolCalls({
  tools,
  calls,
  messages,
  signal,
  events,
  flushOutput,
}: ToolCallExecutionOptions): Promise<"completed" | "aborted"> {
  for (const call of calls) {
    if (signal.aborted) return "aborted";
    const startedAt = Date.now();
    const resolution = resolveToolCall(tools, call);

    // 未下发或没有本地执行器：写成一次失败结果，不终止本轮。
    if (resolution.status === "unavailable") {
      await appendToolFinish(events, call, {
        execution: {
          success: false,
          modelContent: resolution.failure.message,
          error: resolution.failure,
        },
        durationMs: Date.now() - startedAt,
      });
      continue;
    }

    await events.append({
      type: "tool-execution-started",
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      input: call.input,
    });

    let output: unknown;
    try {
      output = await resolution.execute(call.input, {
        toolCallId: call.toolCallId,
        messages,
        abortSignal: signal,
      });
    } catch (error) {
      await flushOutput();
      if (signal.aborted) return "aborted";
      throw error;
    }

    await flushOutput();
    await appendToolFinish(events, call, {
      execution: toModelExecution(output, call.toolName),
      durationMs: Date.now() - startedAt,
    });
  }

  return "completed";
}

function toModelExecution(value: unknown, toolName: string): ModelToolExecution {
  // 注册表工具经 executeToolCall 一定返回 ModelToolExecution；裸值只可能来自绕过注册表的 ToolSet。
  if (isModelToolExecution(value)) return value;
  throw new ToolExecutionContractError(toolName);
}

async function appendToolFinish(
  events: StepEventSink,
  call: ModelToolCall,
  result: { execution: ModelToolExecution; durationMs: number },
): Promise<void> {
  const common = {
    type: "tool-execution-finished" as const,
    toolCallId: call.toolCallId,
    toolName: call.toolName,
    input: call.input,
    durationMs: Math.max(0, Math.round(result.durationMs)),
  };
  const event: AgentStreamEvent = result.execution.success
    ? {
        ...common,
        result: {
          success: true,
          output: result.execution.output,
          // 始终写回模型可见文本：省略字段会让落库条目回退到未预算的原始 output。
          modelContent: result.execution.modelContent,
        },
      }
    : {
        ...common,
        result: {
          success: false,
          // 有输出时错误原因是简短的退出码说明；没有输出时用完整失败文本，保留失败码与上下文。
          errorText:
            result.execution.output === undefined
              ? result.execution.modelContent || result.execution.error.message
              : result.execution.error.message,
          ...(result.execution.output === undefined ? {} : { output: result.execution.output }),
          modelContent: result.execution.modelContent,
        },
      };
  await events.append(event);
}
