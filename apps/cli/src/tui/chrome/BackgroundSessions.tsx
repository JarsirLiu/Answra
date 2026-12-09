/** 后台会话 pill：只统计非活动会话；没有可见内容时不占行。 */
import { Box, Text } from "ink";
import { backgroundCounts, type TuiSessionPresence } from "../app/sessionPresence";
import { BLACK_CIRCLE, TUI_THEME } from "./theme";

interface PillSegment {
  readonly key: string;
  readonly text: string;
  color?: string;
}

export function BackgroundSessions({
  sessions,
  activeConversationId,
}: {
  sessions: readonly TuiSessionPresence[];
  activeConversationId?: string;
}) {
  const counts = backgroundCounts(sessions, activeConversationId);
  const segments: PillSegment[] = [];
  if (counts.running > 0) {
    segments.push({
      key: "running",
      text: `${BLACK_CIRCLE} ${counts.running} running`,
      color: TUI_THEME.suggestion,
    });
  }
  if (counts.queued > 0) segments.push({ key: "queued", text: `${counts.queued} queued` });
  if (counts.failed > 0) {
    segments.push({ key: "failed", text: `! ${counts.failed} failed`, color: TUI_THEME.error });
  }
  if (counts.done > 0) {
    segments.push({ key: "done", text: `✓ ${counts.done} done`, color: TUI_THEME.success });
  }
  if (segments.length === 0) return null;
  return (
    <Box flexShrink={0} paddingX={1}>
      {segments.map((segment, index) => (
        <Text key={segment.key} color={segment.color} dimColor={segment.color === undefined}>
          {index === 0 ? "" : " · "}
          {segment.text}
        </Text>
      ))}
    </Box>
  );
}
