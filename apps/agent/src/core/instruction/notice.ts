/** AGENTS.md 变更提示：渲染文本并追加到当步用户消息；不写 transcript。 */
import type { ModelMessage } from "ai";
import { appendReminder } from "../context/reminder";

const REMINDER_TAG = "system-reminder";

export function buildInstructionChangeNotice(paths: readonly string[]): string {
  return [
    `<${REMINDER_TAG}>`,
    "# agentsMdChanged",
    `AGENTS.md 已更新：${paths.join("、")}`,
    "你在本会话读过的版本已过期，动手前重新读取。",
    `</${REMINDER_TAG}>`,
  ].join("\n");
}

export function withInstructionNotice(
  messages: readonly ModelMessage[],
  paths: readonly string[],
): ModelMessage[] {
  if (paths.length === 0) return [...messages];
  return appendReminder(messages, buildInstructionChangeNotice(paths));
}
