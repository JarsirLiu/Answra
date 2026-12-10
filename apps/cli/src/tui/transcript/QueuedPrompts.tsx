/**
 * 排队输入投影：与 transcript 的 user 消息同形，正文持续可见，直到真正落账。
 *
 * 对齐 Claude Code 的 `PromptInputQueuedCommands`：排队项就是一条普通的 user 消息气泡，
 * 没有额外的状态标签，也不写入 transcript。
 */
import { Box, Text } from "ink";
import type { TuiQueuedPrompt } from "../app/viewStore";
import { TUI_THEME } from "../chrome/theme";
import { MarkdownText } from "./markdown/MarkdownText";

export function QueuedPrompts({ prompts }: { prompts: readonly TuiQueuedPrompt[] }) {
  if (prompts.length === 0) return null;
  return (
    <Box flexDirection="column">
      {prompts.map((prompt) => (
        <Box
          backgroundColor={TUI_THEME.userMessageBackground}
          flexDirection="column"
          key={prompt.id}
          marginTop={1}
          paddingX={1}
        >
          {prompt.text.length > 0 ? <MarkdownText text={prompt.text} /> : null}
          {prompt.imageCount > 0 ? <Text dimColor>{`[${prompt.imageCount} 张图片]`}</Text> : null}
        </Box>
      ))}
    </Box>
  );
}
