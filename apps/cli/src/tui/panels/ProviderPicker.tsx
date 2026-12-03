/** `/provider` 厂商选择器：当前项置顶、已保存项可切换、末尾可进入预设列表；失败时保留列表。 */

import type { SavedModelTarget } from "@answra/shared";
import { Box, Text, useInput } from "ink";
import { useEffect, useState } from "react";
import { PanelFrame } from "../chrome/PanelFrame";
import { TUI_THEME } from "../chrome/theme";
import { ProviderPresetList } from "./ProviderPresetList";
import type { ProviderPickerData } from "./panel";
import {
  type ProviderRow,
  providerLabel,
  providerPickerRows,
  providerPresetRows,
  providerTargetOf,
} from "./providerPresentation";

const VISIBLE_ROWS = 10;

type Stage = "saved" | "presets";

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
  const [stage, setStage] = useState<Stage>("saved");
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
  const presets = providerPresetRows();
  const activeRows = stage === "saved" ? rows : presets;
  const maxStart = Math.max(0, activeRows.length - VISIBLE_ROWS);
  const windowStart = Math.min(Math.max(0, selected - VISIBLE_ROWS + 1), maxStart);
  const visible =
    stage === "saved"
      ? rows.slice(windowStart, windowStart + VISIBLE_ROWS)
      : ([] as readonly ProviderRow[]);
  const above = stage === "saved" ? windowStart : 0;
  const below = stage === "saved" ? rows.length - windowStart - visible.length : 0;
  const loadError =
    state.kind === "error" ? state.message : state.kind === "ready" ? state.data.error : undefined;
  const shownError = error ?? loadError;

  const enterPresets = (): void => {
    setStage("presets");
    setSelected(0);
    setError(undefined);
  };

  const chooseRow = async (row: ProviderRow): Promise<void> => {
    if (busy) return;
    if (row.kind === "add") {
      enterPresets();
      return;
    }
    const target = providerTargetOf(row);
    if (target === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      await activate(target);
      setBusy(false);
    } catch (cause) {
      setBusy(false);
      setError(messageOf(cause));
    }
  };

  const choosePreset = async (providerId: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await addPreset(providerId);
      setBusy(false);
    } catch (cause) {
      setBusy(false);
      setError(messageOf(cause));
    }
  };

  useInput(
    (_input, key) => {
      if (busy) return;
      if (stage === "presets") {
        if (key.escape) {
          setStage("saved");
          setSelected(0);
          setError(undefined);
          return;
        }
        if (presets.length === 0) return;
        if (key.upArrow) {
          setSelected((index) => (index - 1 + presets.length) % presets.length);
          return;
        }
        if (key.downArrow) {
          setSelected((index) => (index + 1) % presets.length);
          return;
        }
        if (!key.return) return;
        const preset = presets[selected];
        if (preset !== undefined) void choosePreset(preset.providerId);
        return;
      }
      if (key.escape) {
        close();
        return;
      }
      if (_input === "a" && !key.ctrl && !key.meta) {
        enterPresets();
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

  const description =
    stage === "presets"
      ? "选择厂商预设；选中后进入现有 /config 表单，只要再填模型和 Key。"
      : "选择当前目标使用的厂商；Enter 切换，a 添加新厂商。";

  const footer = busy
    ? stage === "presets"
      ? "正在打开配置…"
      : "正在切换厂商…"
    : stage === "presets"
      ? "↑/↓ 选择 · Enter 添加 · Esc 返回"
      : "↑/↓ 选择 · Enter 切换 · a 添加厂商 · Esc 关闭";

  return (
    <PanelFrame description={description} footer={footer} title="厂商">
      {state.kind === "loading" ? <Text dimColor>正在读取已保存厂商…</Text> : null}
      {shownError === undefined ? null : (
        <Box marginBottom={1}>
          <Text color={TUI_THEME.error}>{shownError}</Text>
        </Box>
      )}
      {stage === "presets" ? (
        <ProviderPresetList rows={presets} selected={selected} />
      ) : (
        <>
          {above > 0 ? <Text dimColor> ↑ {above} more…</Text> : null}
          {visible.map((row, index) => {
            const focused = windowStart + index === selected;
            return (
              <Box
                key={row.kind === "add" ? "add" : `${row.kind}:${row.providerId}:${row.baseUrl}`}
              >
                <Text color={focused ? TUI_THEME.suggestion : TUI_THEME.text}>
                  {focused ? "❯" : " "}
                </Text>
                {row.kind === "add" ? (
                  <Text bold={focused} color={focused ? TUI_THEME.suggestion : TUI_THEME.text}>
                    {" "}
                    ＋ 添加厂商…
                  </Text>
                ) : (
                  <>
                    <Text color={row.kind === "current" ? TUI_THEME.success : TUI_THEME.inactive}>
                      {" "}
                      {row.kind === "current" ? "✓" : " "}
                    </Text>
                    <Text bold={focused} color={focused ? TUI_THEME.suggestion : TUI_THEME.text}>
                      {" "}
                      {providerLabel(row.providerId)}
                    </Text>
                    <Text dimColor> {row.model}</Text>
                    {row.kind === "current" ? <Text dimColor> 当前</Text> : null}
                  </>
                )}
              </Box>
            );
          })}
          {below > 0 ? <Text dimColor> ↓ {below} more…</Text> : null}
          {state.kind === "ready" && rows.length === 1 && shownError === undefined ? (
            <Text dimColor>还没有已保存厂商。按 a 添加第一个。</Text>
          ) : null}
        </>
      )}
    </PanelFrame>
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}
