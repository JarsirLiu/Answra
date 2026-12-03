/** `/provider` 厂商选择器：列出目录全部厂商，已保存项切换，未配置项进入 `/config`。 */
import type { SavedModelTarget } from "@answra/shared";
import { Box, Text, useInput } from "ink";
import { useEffect, useState } from "react";
import { PanelFrame } from "../chrome/PanelFrame";
import { TUI_THEME } from "../chrome/theme";
import { ProviderRowList } from "./ProviderRowList";
import type { ProviderPickerData } from "./panel";
import {
  type ProviderRow,
  providerAddTargetOf,
  providerPickerRows,
  providerTargetOf,
} from "./providerPresentation";

const VISIBLE_ROWS = 10;

type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly data: ProviderPickerData }
  | { readonly kind: "error"; readonly message: string };

export function ProviderPicker({
  load,
  activate,
  addPreset,
  close,
}: {
  load(): Promise<ProviderPickerData>;
  activate(target: SavedModelTarget): Promise<void>;
  addPreset(providerId: string): Promise<void>;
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
        if (alive) setState({ kind: "ready", data });
      })
      .catch((cause: unknown) => {
        if (alive) setState({ kind: "error", message: messageOf(cause) });
      });
    return () => {
      alive = false;
    };
  }, [load]);

  const data = state.kind === "ready" ? state.data : undefined;
  const rows = data === undefined ? [] : providerPickerRows(data);
  const maxStart = Math.max(0, rows.length - VISIBLE_ROWS);
  const windowStart = Math.min(Math.max(0, selected - VISIBLE_ROWS + 1), maxStart);
  const visible = rows.slice(windowStart, windowStart + VISIBLE_ROWS);
  const above = windowStart;
  const below = rows.length - windowStart - visible.length;
  const loadError =
    state.kind === "error" ? state.message : state.kind === "ready" ? state.data.error : undefined;
  const shownError = error ?? loadError;

  const chooseRow = async (row: ProviderRow): Promise<void> => {
    const target = providerTargetOf(row);
    const addTarget = providerAddTargetOf(row);
    if (target === undefined && addTarget === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      if (target !== undefined) await activate(target);
      else if (addTarget !== undefined) await addPreset(addTarget);
      setBusy(false);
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
      if (row !== undefined) void chooseRow(row);
    },
    { isActive: !busy },
  );

  const footer = busy ? "正在切换厂商…" : "↑/↓ 选择 · Enter 切换/配置 · Esc 关闭";

  return (
    <PanelFrame
      description="选择厂商：已保存的直接切换，未配置的进入 /config 补全配置。"
      footer={footer}
      title="厂商"
    >
      {state.kind === "loading" ? <Text dimColor>正在读取厂商…</Text> : null}
      {shownError === undefined ? null : (
        <Box marginBottom={1}>
          <Text color={TUI_THEME.error}>{shownError}</Text>
        </Box>
      )}
      {above > 0 ? <Text dimColor> ↑ {above} more…</Text> : null}
      <ProviderRowList rows={visible} selected={selected - windowStart} />
      {below > 0 ? <Text dimColor> ↓ {below} more…</Text> : null}
    </PanelFrame>
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}
