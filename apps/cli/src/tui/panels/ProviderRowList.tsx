/** `/provider` 厂商列表：渲染当前、已保存与未配置厂商；只呈现，不注册输入。 */
import { Box, Text } from "ink";
import { TUI_THEME } from "../chrome/theme";
import { type ProviderRow, providerIsCustom, providerLabel } from "./providerPresentation";

export function ProviderRowList({
  rows,
  selected,
}: {
  rows: readonly ProviderRow[];
  selected: number;
}) {
  return (
    <>
      {rows.map((row, index) => {
        const focused = index === selected;
        const available = row.kind === "available";
        return (
          <Box key={`${row.kind}:${row.providerId}:${row.baseUrl}`}>
            <Text color={focused ? TUI_THEME.suggestion : TUI_THEME.text}>
              {focused ? "❯" : " "}
            </Text>
            <Text color={row.kind === "current" ? TUI_THEME.success : TUI_THEME.inactive}>
              {" "}
              {row.kind === "current" ? "✓" : " "}
            </Text>
            <Text
              bold={focused}
              color={
                focused ? TUI_THEME.suggestion : available ? TUI_THEME.inactive : TUI_THEME.text
              }
            >
              {" "}
              {providerLabel(row.providerId)}
            </Text>
            {available ? (
              <Text dimColor>
                {providerIsCustom(row.providerId) ? " 自己填写 Base URL" : " 未配置"}
              </Text>
            ) : (
              <>
                <Text dimColor> {row.model}</Text>
                {row.kind === "current" ? <Text dimColor> 当前</Text> : null}
              </>
            )}
          </Box>
        );
      })}
    </>
  );
}
