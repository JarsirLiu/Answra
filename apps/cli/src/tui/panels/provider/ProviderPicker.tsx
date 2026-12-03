/** `/provider` 厂商选择器：列出目录全部厂商，已保存项切换，未配置项进入 `/config`。 */
import type { SavedModelTarget } from "@answra/shared";
import { Box, Text, useInput } from "ink";
import { useEffect, useState } from "react";
import { PanelFrame } from "../../chrome/PanelFrame";
import { TUI_THEME } from "../../chrome/theme";
import type { ProviderPickerData } from "../panel";
import { ProviderKeyEditor } from "./ProviderKeyEditor";
import { ProviderRowList } from "./ProviderRowList";
import {
  type ProviderRow,
  providerAddTargetOf,
  providerLabel,
  providerPickerRows,
  providerTargetOf,
} from "./providerPresentation";

const VISIBLE_ROWS = 10;

type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly data: ProviderPickerData }
  | { readonly kind: "error"; readonly message: string };

interface EditingKey {
  readonly providerId: string;
  readonly label: string;
  readonly hasKey: boolean;
}

export function ProviderPicker({
  load,
  activate,
  addPreset,
  editKey,
  close,
}: {
  load(): Promise<ProviderPickerData>;
  activate(target: SavedModelTarget): Promise<void>;
  addPreset(providerId: string): Promise<void>;
  editKey(providerId: string, apiKey: string): Promise<void>;
  close(): void;
}) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [selected, setSelected] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [editingKey, setEditingKey] = useState<EditingKey>();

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

  const saveKey = async (providerId: string, apiKey: string): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      await editKey(providerId, apiKey);
      setState((current) =>
        current.kind === "ready"
          ? { kind: "ready", data: withKeyState(current.data, providerId, apiKey.trim() !== "") }
          : current,
      );
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  useInput(
    (input, key) => {
      if (busy || editingKey !== undefined) return;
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
      if (input === "e" && data?.canEditKeys === true) {
        const row = rows[selected];
        if (row !== undefined) {
          setError(undefined);
          setEditingKey({
            providerId: row.providerId,
            label: providerLabel(row.providerId),
            hasKey: row.hasKey === true,
          });
        }
        return;
      }
      if (!key.return) return;
      const row = rows[selected];
      if (row !== undefined) void chooseRow(row);
    },
    { isActive: !busy && editingKey === undefined },
  );

  const footer = busy
    ? "正在处理厂商…"
    : editingKey !== undefined
      ? "Enter 保存 · Esc 取消"
      : data?.canEditKeys === true
        ? "↑/↓ 选择 · Enter 切换/配置 · e 改 Key · Esc 关闭"
        : "↑/↓ 选择 · Enter 切换/配置 · Esc 关闭";

  return (
    <PanelFrame
      description={
        data?.canEditKeys === true
          ? "选择厂商：已保存的直接切换，未配置的进入 /config；e 修改该厂商的 Key。"
          : "选择厂商：已保存的直接切换，未配置的进入 /config。"
      }
      footer={footer}
      title="厂商"
    >
      {state.kind === "loading" ? <Text dimColor>正在读取厂商…</Text> : null}
      {shownError === undefined ? null : (
        <Box marginBottom={1}>
          <Text color={TUI_THEME.error}>{shownError}</Text>
        </Box>
      )}
      {data?.keyStatusError === undefined ? null : (
        <Box marginBottom={1}>
          <Text color={TUI_THEME.warning}>无法读取 Key 状态：{data.keyStatusError}</Text>
        </Box>
      )}
      {above > 0 ? <Text dimColor> ↑ {above} more…</Text> : null}
      <ProviderRowList rows={visible} selected={selected - windowStart} />
      {below > 0 ? <Text dimColor> ↓ {below} more…</Text> : null}
      {data?.canEditKeys === false ? (
        <Box marginTop={1}>
          <Text dimColor>当前目标不支持在本面板修改 Key；远程目标的 Key 请在 host 上配置。</Text>
        </Box>
      ) : null}
      {editingKey === undefined ? null : (
        <ProviderKeyEditor
          busy={busy}
          hasKey={editingKey.hasKey}
          label={editingKey.label}
          onCancel={() => setEditingKey(undefined)}
          onSubmit={(value) => {
            if (editingKey === undefined) return;
            const providerId = editingKey.providerId;
            setEditingKey(undefined);
            const text = value.trim();
            // 空输入只关闭编辑器，不清除已有 Key；清除需要显式输入 `-`，与 /config 一致。
            if (text === "") return;
            void saveKey(providerId, text === "-" ? "" : text);
          }}
        />
      )}
    </PanelFrame>
  );
}

/** 保存成功后只改一行的 Key 状态，避免整张列表重新读 keychain。 */
function withKeyState(
  data: ProviderPickerData,
  providerId: string,
  hasKey: boolean,
): ProviderPickerData {
  if (data.keyed === undefined) return data;
  const keyed = new Set(data.keyed);
  if (hasKey) keyed.add(providerId);
  else keyed.delete(providerId);
  return { ...data, keyed: [...keyed] };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}
