/** 工具结果进入模型上下文的文本：新条目复用执行器预算，旧条目按固定上限回退。 */

/**
 * 没有执行器预算的工具文本：旧条目回退，以及 SDK 自行结算的 tool-result。
 *
 * 新条目的长度由各工具的 `resultBudget` 决定；这里只为修复前写入的历史和
 * 不经 `executeToolCall` 的 SDK 结果兜底，避免一条超大的结构化输出
 * （例如压缩包里的单行 minified JS）再次进入请求。
 */
export const TOOL_OUTPUT_FALLBACK_MAX_CHARS = 50_000;

const TRUNCATION_MARKER = "\n[工具输出过长，已按回退上限截断]";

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

/** 旧条目回退路径：序列化后按字符上限截断，`modelContent` 存在时不应调用。 */
export function boundedToolOutputText(output: unknown): string {
  const text = stringifyToolOutput(output);
  return text.length > TOOL_OUTPUT_FALLBACK_MAX_CHARS
    ? `${text.slice(0, TOOL_OUTPUT_FALLBACK_MAX_CHARS)}${TRUNCATION_MARKER}`
    : text;
}
