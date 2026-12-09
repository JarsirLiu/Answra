/** 把保留用户消息、摘要与尾段组装成模型上下文；摘要始终是 synthetic user message。 */
import type { ModelMessage } from "ai";
import type { ContextMessage } from "../transcript/contextMessage";
import type { ContextView } from "../transcript/contextTranscript";

/** 条目化上下文的唯一投影入口：切分已在 `ContextTranscript.contextView` 完成。 */
export function projectContextView({
  view,
  project,
}: {
  view: ContextView;
  project: (messages: readonly ContextMessage[]) => ModelMessage[];
}): ModelMessage[] {
  const compaction = view.compaction;
  if (compaction === undefined) return project(view.tail);
  return [
    ...project(view.retained),
    {
      role: "user",
      content: [{ type: "text", text: summaryMessageText(compaction) }],
    },
    ...project(view.tail),
  ];
}

function summaryMessageText(compaction: {
  summary: string;
  omittedMessages?: number;
  summaryInputTruncated?: boolean;
}): string {
  const loss: string[] = [];
  if ((compaction.omittedMessages ?? 0) > 0) {
    loss.push(`更早的 ${compaction.omittedMessages} 条消息未纳入本次摘要。`);
  }
  if (compaction.summaryInputTruncated) {
    loss.push("摘要输入曾因长度限制被截断。");
  }
  const lossText = loss.length > 0 ? `${loss.join("")}\n\n` : "";
  return `以下是之前会话的摘要。基于摘要继续，不要重复已完成的工作；尤其不要重做已完成的写文件、提交、发消息或运行命令等有副作用的操作，需要时先做只读验证，不要臆测摘要未包含的细节。\n\n${lossText}${compaction.summary}`;
}
