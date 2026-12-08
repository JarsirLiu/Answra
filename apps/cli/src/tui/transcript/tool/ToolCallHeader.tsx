/** Tool header row: state glyph, bold action label, params, and failure dot. */
import { Box, Text } from "ink";
import type { ToolSummary } from "../../../presentation/toolSummary";
import { ToolLoader } from "../../chrome/ToolLoader";
import { BLACK_CIRCLE, TUI_THEME } from "../../chrome/theme";
import { SelectableText } from "../SelectableText";
import { TOOL_HEADER_WIDTH } from "./toolLayout";

export function ToolCallHeader({
  summary,
  running,
  failed,
  stateLabel,
}: {
  summary: ToolSummary;
  running: boolean;
  failed: boolean;
  /** 中断/拒绝的状态词；失败不用后缀，由结果行 `Error:` 表达。 */
  stateLabel?: string;
}) {
  return (
    <Box flexDirection="row" width="100%">
      <Box flexShrink={0} width={TOOL_HEADER_WIDTH}>
        {running ? (
          <ToolLoader />
        ) : (
          <Text color={failed ? TUI_THEME.error : TUI_THEME.success}>{BLACK_CIRCLE}</Text>
        )}
      </Box>
      <SelectableText>
        <Text bold>{summary.label}</Text>
        <Text>(</Text>
        <Text>{summary.target}</Text>
        <Text>)</Text>
        {summary.extra ? <Text dimColor>{summary.extra}</Text> : null}
        {stateLabel ? <Text dimColor> · {stateLabel}</Text> : null}
      </SelectableText>
    </Box>
  );
}
