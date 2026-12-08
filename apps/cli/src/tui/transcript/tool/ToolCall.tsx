/** Tool row composition: header, result line, and bounded details. */
import type { ConversationMessagePart } from "@answra/shared";
import { isToolFailed, isToolRunning, presentToolCall } from "@answra/ui/tool-presentation";
import { Box } from "ink";
import { memo, useMemo } from "react";
import { summarizePresentation } from "../../../presentation/toolSummary";
import { ToolCallHeader } from "./ToolCallHeader";
import { ToolDetails } from "./ToolDetails";
import { ToolResultLine } from "./ToolResultLine";
import { showsToolErrorLine, TOOL_EXPAND_HINT } from "./toolLayout";

type ToolPart = Extract<ConversationMessagePart, { kind: "tool" }>;

export const ToolCall = memo(function ToolCall({
  part,
  expanded = false,
  nested = false,
}: {
  part: ToolPart;
  expanded?: boolean;
  nested?: boolean;
}) {
  const presentation = useMemo(
    () =>
      presentToolCall({
        toolName: part.toolName,
        state: part.state,
        input: part.input,
        inputText: part.inputText,
        output: part.output,
        errorText: part.errorText,
        title: part.title,
        ...(part.durationMs === undefined ? {} : { durationMs: part.durationMs }),
      }),
    [part],
  );
  const running = isToolRunning(part.state);
  // 红点表达失败/中断/拒绝；`Error:` 行只在真正失败时出现，两者不是同一个判定。
  const failedDot = isToolFailed(part.state) || presentation.errorText !== undefined;
  // 中断/拒绝没有失败原因可展示，保留状态词；真正的失败由 `Error:` 行表达。
  const stateLabel =
    part.state === "interrupted" ? "interrupted" : part.state === "denied" ? "denied" : undefined;
  const errorLine = showsToolErrorLine(presentation);
  const summary = summarizePresentation(presentation);
  const hint = presentation.expandable && !expanded ? TOOL_EXPAND_HINT : undefined;
  const showResult =
    presentation.resultLine !== undefined ||
    presentation.errorText !== undefined ||
    hint !== undefined;

  return (
    <Box flexDirection="column" marginTop={nested ? 0 : 1} width="100%">
      <ToolCallHeader
        failed={failedDot}
        running={running}
        summary={summary}
        {...(stateLabel === undefined ? {} : { stateLabel })}
      />
      {showResult ? (
        <ToolResultLine
          error={errorLine}
          errorText={presentation.errorText}
          expanded={expanded}
          hint={hint}
          resultLine={presentation.resultLine}
        />
      ) : null}
      {presentation.details.length > 0 ? (
        <ToolDetails expanded={expanded} presentation={presentation} />
      ) : null}
    </Box>
  );
});
