/** 单次工具调用：输入校验、归一化、超时/取消、handler 与模型投影；预算只在这里应用。 */
import {
  type AnyToolEntry,
  isToolHandlerFailure,
  type ToolContext,
  type ToolResult,
} from "../contracts";
import { boundToolOutput, TOOL_OUTPUT_CAPTURE_BYTES } from "../outputBound";
import { ToolExecutionError, toFailure } from "./result";
import { runWithToolTimeout } from "./timeout";

export async function executeToolCall(
  entry: AnyToolEntry,
  rawInput: unknown,
  context: ToolContext,
): Promise<ToolResult> {
  const startedAt = Date.now();
  if (context.signal.aborted) return toFailure("aborted", "工具调用已取消", startedAt);

  const invalid = entry.validateInput?.(rawInput);
  if (invalid) return toFailure(invalid.code, invalid.message, startedAt);

  let input: unknown;
  try {
    input = entry.resolveInput ? await entry.resolveInput(rawInput, context) : rawInput;
  } catch (error) {
    if (error instanceof ToolExecutionError) return toFailure(error.code, error.message, startedAt);
    throw error;
  }

  try {
    const output = await runWithToolTimeout(entry.metadata.timeoutMs, context.signal, (signal) =>
      entry.handler(input, { ...context, signal }),
    );
    if (isToolHandlerFailure(output)) return toFailure(output.code, output.message, startedAt);

    const modelContent = entry.formatModelContent
      ? entry.formatModelContent(output)
      : defaultModelContent(output);
    if (Buffer.byteLength(modelContent, "utf8") > TOOL_OUTPUT_CAPTURE_BYTES)
      return toFailure(
        "output-too-large",
        `工具输出超过 ${TOOL_OUTPUT_CAPTURE_BYTES} 字节捕获上限`,
        startedAt,
      );

    const bounded = boundToolOutput(modelContent);
    const failure = entry.failureOf?.(output, input);
    if (failure !== undefined) {
      return {
        success: false,
        error: failure,
        // 结构化结果只给事件/持久化/UI；模型仍只消费 bounded 文本，二者不互相替代。
        output: entry.exposeOutput ? output : bounded,
        modelContent: bounded,
        durationMs: Date.now() - startedAt,
      };
    }
    return {
      success: true,
      output,
      modelContent: bounded,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    if (error instanceof ToolExecutionError) return toFailure(error.code, error.message, startedAt);
    if (context.signal.aborted) return toFailure("aborted", "工具调用已取消", startedAt);
    throw error;
  }
}

function defaultModelContent(output: unknown): string {
  if (typeof output === "string") return output;
  const serialized = JSON.stringify(output);
  return serialized ?? String(output);
}
