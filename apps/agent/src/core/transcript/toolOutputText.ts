/** 工具结果进入模型上下文的文本：新条目由执行器预算，旧条目与 SDK 结果复用同一函数。 */
import { boundToolOutput } from "../tool/outputBound";

/** 序列化工具输出；与结构化输出到模型文本的既有口径一致。 */
export function stringifyToolOutput(output: unknown): string {
  if (typeof output === "string") return output;
  if (output === undefined) return "工具执行完成，但没有返回结果。";
  try {
    return JSON.stringify(output) ?? String(output);
  } catch {
    return String(output);
  }
}

/**
 * 没有 `modelContent` 的条目（修复前写入的历史、SDK 自行结算的 tool-result）
 * 按与执行器相同的上界截断，不维护第二个数字。
 */
export function boundedToolOutputText(output: unknown): string {
  return boundToolOutput(stringifyToolOutput(output));
}
