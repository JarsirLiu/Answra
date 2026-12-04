import { Globe } from "lucide-react";
import { presentToolCall } from "../../../tool-presentation";
import { ToolCallCard } from "../ToolCallCard";
import { ToolDetailSection, ToolErrorBlock, ToolOutputBlock } from "../ToolCallDetails";
import type { ToolCallRendererProps } from "../toolCallPart";
import { clipText, MAX_TOOL_VALUE_CHARS, toolFailureText } from "../toolCallPresentation";

/**
 * WebFetch：摘要行是 URL + 抓取结果，展开后显示正文。
 * 文案与状态由共享 presenter 决定，桌面端只负责 React 呈现。
 */
export function WebFetchToolCall({ part }: ToolCallRendererProps) {
  const presentation = presentToolCall({
    toolName: part.toolName,
    state: part.state,
    input: part.input,
    output: part.output,
    errorText: part.errorText,
    title: part.title,
  });
  const failure = toolFailureText(part.errorText);
  const error = failure ? clipText(failure, MAX_TOOL_VALUE_CHARS) : undefined;
  const body = presentation.details.find((detail) => detail.kind === "text");

  return (
    <ToolCallCard
      actionLabel="抓取网页"
      icon={<Globe size={14} />}
      part={part}
      primary={presentation.primary}
      summaryExtra={presentation.resultLine}
    >
      {error !== undefined || body !== undefined ? (
        <>
          {error ? <ToolErrorBlock text={error.text} /> : null}
          {body?.kind === "text" ? (
            <ToolDetailSection label={body.label ?? "正文"}>
              <ToolOutputBlock text={body.text} />
            </ToolDetailSection>
          ) : null}
        </>
      ) : undefined}
    </ToolCallCard>
  );
}
