/** Tool result line under the `⎿` gutter, including error text and expand hint. */
import { Box, Text } from "ink";
import { TUI_THEME } from "../../chrome/theme";
import { SelectableText } from "../SelectableText";
import {
  TOOL_COLLAPSED_ERROR_LINES,
  TOOL_RESULT_GUTTER,
  TOOL_RESULT_GUTTER_WIDTH,
} from "./toolLayout";

export function ToolResultLine({
  error,
  resultLine,
  errorText,
  hint,
  expanded = false,
}: {
  error: boolean;
  resultLine?: string;
  errorText?: string;
  hint?: string;
  expanded?: boolean;
}) {
  if (error) {
    const errorLines = formatError(errorText).split("\n");
    const shown = expanded ? errorLines : errorLines.slice(0, TOOL_COLLAPSED_ERROR_LINES);
    const hidden = errorLines.length - shown.length;
    return (
      <Box flexDirection="row" width="100%">
        <Box flexShrink={0} width={TOOL_RESULT_GUTTER_WIDTH}>
          <Text color={TUI_THEME.error}>{TOOL_RESULT_GUTTER}</Text>
        </Box>
        <Box flexDirection="column" flexGrow={1} flexShrink={1}>
          <SelectableText color={TUI_THEME.error}>{shown.join("\n")}</SelectableText>
          {hidden > 0 ? (
            <SelectableText dimColor>
              {`… +${hidden} ${hidden === 1 ? "line" : "lines"} (ctrl+o to see all)`}
            </SelectableText>
          ) : hint ? (
            <SelectableText dimColor>{hint}</SelectableText>
          ) : null}
        </Box>
      </Box>
    );
  }

  return (
    <Box flexDirection="row" width="100%">
      <Box flexShrink={0} width={TOOL_RESULT_GUTTER_WIDTH}>
        <Text color={TUI_THEME.inactive}>{TOOL_RESULT_GUTTER}</Text>
      </Box>
      <Box flexDirection="column" flexGrow={1} flexShrink={1}>
        <SelectableText dimColor>
          {resultLine ?? ""}
          {hint ? <Text dimColor>{hint}</Text> : null}
        </SelectableText>
      </Box>
    </Box>
  );
}

function formatError(text: string | undefined): string {
  const trimmed = text?.trim() ?? "";
  if (trimmed.length === 0) return "Error: 工具调用失败";
  return /^(?:Error|Cancelled):/u.test(trimmed) ? trimmed : `Error: ${trimmed}`;
}
