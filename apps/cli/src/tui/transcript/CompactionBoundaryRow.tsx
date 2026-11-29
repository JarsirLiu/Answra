/** 压缩边界：Claude 风格的 boundary 行；摘要正文只在详细 transcript 中显示。 */
import { Box } from "ink";
import { BLACK_CIRCLE, TUI_THEME } from "../chrome/theme";
import type { TuiCompactionBoundary } from "./compactionBoundary";
import { COMPACTION_BOUNDARY_TEXT, COMPACTION_SUMMARY_TITLE } from "./compactionText";
import { MessageResponse } from "./MessageResponse";
import { SelectableText } from "./SelectableText";

export function CompactionBoundaryRow({
  boundary,
  expanded,
}: {
  boundary: TuiCompactionBoundary;
  expanded: boolean;
}) {
  // Answra 的自动压缩与手动 /compact 都对应 Claude Code 的 default 分支：
  // 普通模式只留 boundary 行，摘要正文随 ctrl+o 的详细 transcript 出现。
  if (boundary.summary === undefined || !expanded) {
    return (
      <Box marginY={1}>
        <SelectableText dimColor>{COMPACTION_BOUNDARY_TEXT}</SelectableText>
      </Box>
    );
  }
  return (
    <Box flexDirection="column" marginTop={1} width="100%">
      <Box flexDirection="row">
        <Box flexShrink={0} width={2}>
          <SelectableText color={TUI_THEME.text}>{BLACK_CIRCLE}</SelectableText>
        </Box>
        <SelectableText bold>{COMPACTION_SUMMARY_TITLE}</SelectableText>
      </Box>
      <MessageResponse>
        <SelectableText>{boundary.summary}</SelectableText>
      </MessageResponse>
    </Box>
  );
}
