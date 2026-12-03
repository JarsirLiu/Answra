/** 添加厂商阶段的预设列表：只渲染行与选中态，不注册输入。 */
import { Box, Text } from "ink";
import { TUI_THEME } from "../chrome/theme";
import type { ProviderPresetRow } from "./providerPresentation";

export function ProviderPresetList({
  rows,
  selected,
}: {
  rows: readonly ProviderPresetRow[];
  selected: number;
}) {
  return (
    <>
      {rows.map((row, index) => {
        const focused = index === selected;
        return (
          <Box key={row.providerId}>
            <Text color={focused ? TUI_THEME.suggestion : TUI_THEME.text}>
              {focused ? "❯" : " "}
            </Text>
            <Text bold={focused} color={focused ? TUI_THEME.suggestion : TUI_THEME.text}>
              {" "}
              {row.label}
            </Text>
            {row.baseUrl === "" ? (
              <Text dimColor> 自己填写 Base URL</Text>
            ) : (
              <Text dimColor> {row.baseUrl.replace(/^https?:\/\//, "")}</Text>
            )}
          </Box>
        );
      })}
    </>
  );
}
