/** `/effort` 推理强度选择器：默认项 + 当前厂商支持的档位；候选项不在这里生成。 */

import type { ReasoningLevel } from "@answra/shared";
import { Box, Text, useInput } from "ink";
import { useEffect, useState } from "react";
import { PanelFrame } from "../chrome/PanelFrame";
import { TUI_THEME } from "../chrome/theme";
import type { EffortPickerData } from "./panel";

type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly data: EffortPickerData }
  | { readonly kind: "error"; readonly message: string };

interface EffortRow {
  /** `undefined` 表示「默认（厂商决定）」这一行。 */
  readonly level?: ReasoningLevel;
  readonly label: string;
}

function rowsOf(data: EffortPickerData): readonly EffortRow[] {
  return [
    { label: "默认（厂商决定，不发送参数）" },
    ...data.options.map((option) => ({
      level: option.level,
      label: `${option.label}（${option.level}）`,
    })),
  ];
}

export function EffortPicker({
  load,
  select,
  close,
}: {
  load(): Promise<EffortPickerData>;
  select(level: ReasoningLevel | undefined): Promise<void>;
  close(): void;
}) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [selected, setSelected] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let alive = true;
    load()
      .then((data) => {
        if (!alive) return;
        const index = rowsOf(data).findIndex((row) => row.level === data.current);
        setSelected(index < 0 ? 0 : index);
        setState({ kind: "ready", data });
      })
      .catch((cause: unknown) => {
        if (alive) setState({ kind: "error", message: messageOf(cause) });
      });
    return () => {
      alive = false;
    };
  }, [load]);

  const rows = state.kind === "ready" ? rowsOf(state.data) : [];
  const loadError = state.kind === "error" ? state.message : undefined;
  const shownError = error ?? loadError;

  const choose = async (level: ReasoningLevel | undefined) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await select(level);
      setBusy(false);
      close();
    } catch (cause) {
      setBusy(false);
      setError(messageOf(cause));
    }
  };

  useInput(
    (_input, key) => {
      if (busy) return;
      if (key.escape) {
        close();
        return;
      }
      if (rows.length === 0) return;
      if (key.upArrow) {
        setSelected((index) => (index - 1 + rows.length) % rows.length);
        return;
      }
      if (key.downArrow) {
        setSelected((index) => (index + 1) % rows.length);
        return;
      }
      if (!key.return) return;
      const row = rows[selected];
      if (row !== undefined) void choose(row.level);
    },
    { isActive: !busy },
  );

  return (
    <PanelFrame
      title="Select reasoning effort"
      description={
        state.kind === "ready"
          ? `当前模型：${state.data.model}；只影响聊天请求，答题固定按低强度发送。`
          : "只影响聊天请求，答题固定按低强度发送。"
      }
      footer={busy ? "正在保存推理强度…" : "↑/↓ 选择 · Enter 应用 · Esc 取消"}
    >
      {state.kind === "loading" ? <Text dimColor>正在读取当前档位…</Text> : null}
      {state.kind === "ready" && state.data.unsupported !== undefined ? (
        <Box marginBottom={1}>
          <Text color={TUI_THEME.warning}>
            旧档位 {state.data.unsupported} 不被当前厂商支持，已按默认处理。
          </Text>
        </Box>
      ) : null}
      {shownError === undefined ? null : (
        <Box marginBottom={1}>
          <Text color={TUI_THEME.error}>{shownError}</Text>
        </Box>
      )}
      {rows.map((row, index) => {
        const focused = index === selected;
        const isCurrent =
          state.kind === "ready" &&
          row.level === state.data.current &&
          // 「默认」行只有在确实未设置时才算当前项。
          (row.level !== undefined || state.data.current === undefined);
        return (
          <Box key={row.level ?? "default"}>
            <Text color={focused ? TUI_THEME.suggestion : TUI_THEME.text}>
              {focused ? "❯" : " "}
            </Text>
            <Text color={isCurrent ? TUI_THEME.success : TUI_THEME.inactive}>
              {" "}
              {isCurrent ? "✓" : " "}
            </Text>
            <Text bold={focused} color={focused ? TUI_THEME.suggestion : TUI_THEME.text}>
              {" "}
              {row.label}
            </Text>
          </Box>
        );
      })}
    </PanelFrame>
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}
