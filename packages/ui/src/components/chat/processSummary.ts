/** 已完成消息的“工作过程”摘要：只统计工具类别与失败数，不解析工具输出。 */
import { presentToolCall, type ToolCategory } from "../../tool-presentation";
import type { ToolCallPart } from "../tool-call/toolCallPart";

export interface ProcessCategoryCount {
  readonly category: ToolCategory;
  readonly label: string;
  readonly count: number;
}

export interface ProcessSummary {
  readonly steps: number;
  readonly failedSteps: number;
  readonly interruptedSteps: number;
  readonly counts: readonly ProcessCategoryCount[];
}

/** 固定顺序保证同类过程在不同消息里的摘要读起来一致。 */
const CATEGORY_ORDER: readonly ToolCategory[] = [
  "read",
  "search",
  "web",
  "list",
  "command",
  "write",
  "skill",
  "other",
];

const CATEGORY_LABEL: Readonly<Record<ToolCategory, string>> = {
  read: "读取",
  search: "搜索",
  web: "联网",
  list: "列出",
  command: "命令",
  write: "修改",
  skill: "技能",
  other: "其他",
};

/** 工具类别由共享展示层判定，这里不重复解析工具输入。 */
export function summarizeProcess(tools: readonly ToolCallPart[]): ProcessSummary {
  const counts = new Map<ToolCategory, number>();
  let failedSteps = 0;
  let interruptedSteps = 0;

  for (const tool of tools) {
    const presentation = presentToolCall({
      toolName: tool.toolName,
      state: tool.state,
      input: tool.input,
      inputText: tool.inputText,
      output: tool.output,
      errorText: tool.errorText,
      title: tool.title,
      durationMs: tool.durationMs,
    });
    counts.set(presentation.category, (counts.get(presentation.category) ?? 0) + 1);
    if (tool.state === "failed" || tool.state === "denied") failedSteps += 1;
    else if (tool.state === "interrupted") interruptedSteps += 1;
  }

  return {
    steps: tools.length,
    failedSteps,
    interruptedSteps,
    counts: CATEGORY_ORDER.flatMap((category) => {
      const count = counts.get(category) ?? 0;
      return count === 0 ? [] : [{ category, label: CATEGORY_LABEL[category], count }];
    }),
  };
}
