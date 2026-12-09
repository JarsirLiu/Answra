/** 当步临时提醒的追加原语：不写 transcript，也不解析提醒文本。 */
import type { ModelMessage } from "ai";

/**
 * 把一段提醒合并进当步用户消息；末尾不是用户消息时补一条 synthetic user 消息。
 * 调用方各自负责提醒文本的形状，这里只管位置。
 */
export function appendReminder(messages: readonly ModelMessage[], text: string): ModelMessage[] {
  const last = messages[messages.length - 1];
  if (last?.role !== "user") {
    return [...messages, { role: "user", content: [{ type: "text", text }] }];
  }
  return [...messages.slice(0, -1), appendText(last, text)];
}

function appendText(message: Extract<ModelMessage, { role: "user" }>, text: string): ModelMessage {
  const content =
    typeof message.content === "string"
      ? [{ type: "text" as const, text: message.content }]
      : message.content;
  return { ...message, content: [...content, { type: "text" as const, text }] };
}
