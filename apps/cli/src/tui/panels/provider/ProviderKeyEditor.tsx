/** `/provider` 的 API Key 编辑器：单行密文输入，回车保存；输入 `-` 清除。 */
import { Box, Text, useWindowSize } from "ink";
import { useState } from "react";
import { TUI_THEME } from "../../chrome/theme";
import { PromptInput } from "../../composer/PromptInput";
import { maskApiKeyForInput } from "../configForm";

const EDITOR_CHROME_COLUMNS = 8;

export function ProviderKeyEditor({
  label,
  hasKey,
  busy,
  onSubmit,
  onCancel,
}: {
  label: string;
  hasKey: boolean;
  busy: boolean;
  onSubmit(value: string): void;
  onCancel(): void;
}) {
  const { columns } = useWindowSize();
  const [revealed, setRevealed] = useState(false);
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text color={TUI_THEME.suggestion}>
        {label} API Key
        <Text dimColor>
          {hasKey ? "（已存 Key · 输入 - 清除 · Ctrl+R 显示）" : "（Enter 保存 · Ctrl+R 显示）"}
        </Text>
      </Text>
      <PromptInput
        active
        allowEmptySubmit
        busy={busy}
        columns={Math.max(20, columns - EDITOR_CHROME_COLUMNS)}
        commandsEnabled={false}
        exitOnCtrlC={false}
        historyEnabled={false}
        idleHint={hasKey ? "直接回车不修改；输入 - 清除" : "粘贴 API Key，Enter 保存"}
        marginTop={0}
        maxVisibleLines={1}
        onEscape={onCancel}
        onSubmit={(value) => onSubmit(value)}
        onToggleSecret={() => setRevealed((value) => !value)}
        secret={!revealed}
        secretMask={maskApiKeyForInput}
        showBorder={false}
        showHints={false}
        showPointer={false}
      />
    </Box>
  );
}
