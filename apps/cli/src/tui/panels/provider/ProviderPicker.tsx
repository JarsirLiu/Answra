/**
 * `/provider` 厂商面板：列表负责切换与打开表单，表单负责编辑端点、模型与 Key。
 *
 * 列表项按 Enter：当前项与未配置项打开表单，已保存项直接切换；按 `e` 编辑当前项
 * 或已保存项。目录厂商的端点在表单里只读，自定义厂商可填，因此厂商身份不会因为
 * 改地址被反查成另一家。
 */
import type { SavedModelTarget } from "@answra/shared";
import { Box, Text, useInput } from "ink";
import { useCallback, useEffect, useState } from "react";
import { PanelFrame } from "../../chrome/PanelFrame";
import { TUI_THEME } from "../../chrome/theme";
import type { ProviderPickerData } from "../panel";
import { ProviderForm } from "./ProviderForm";
import { ProviderRowList } from "./ProviderRowList";
import type { ProviderFormData, ProviderFormRequest, ProviderSaveInput } from "./providerFormModel";
import {
  type ProviderRow,
  providerLabel,
  providerPickerRows,
  providerTargetOf,
} from "./providerPresentation";

const VISIBLE_ROWS = 10;

type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly data: ProviderPickerData }
  | { readonly kind: "error"; readonly message: string };

type FormState =
  | { readonly kind: "loading"; readonly label: string }
  | { readonly kind: "ready"; readonly data: ProviderFormData }
  | { readonly kind: "error"; readonly label: string; readonly message: string };

export function ProviderPicker({
  load,
  activate,
  openForm,
  save,
  close,
}: {
  load(): Promise<ProviderPickerData>;
  activate(target: SavedModelTarget): Promise<void>;
  openForm(request: ProviderFormRequest): Promise<ProviderFormData>;
  save(input: ProviderSaveInput): Promise<void>;
  close(): void;
}) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [selected, setSelected] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [form, setForm] = useState<FormState>();

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setState({ kind: "ready", data: await load() });
    } catch (cause) {
      setState({ kind: "error", message: messageOf(cause) });
    }
  }, [load]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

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

  const open = async (request: ProviderFormRequest, label: string): Promise<void> => {
    setForm({ kind: "loading", label });
    setError(undefined);
    try {
      setForm({ kind: "ready", data: await openForm(request) });
    } catch (cause) {
      setForm({ kind: "error", label, message: messageOf(cause) });
    }
  };

  const chooseRow = async (row: ProviderRow): Promise<void> => {
    if (row.kind === "current") {
      await open({ kind: "current" }, providerLabel(row.providerId));
      return;
    }
    if (row.kind === "available") {
      await open({ kind: "new", providerId: row.providerId }, providerLabel(row.providerId));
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

  const editRow = async (row: ProviderRow): Promise<void> => {
    if (row.kind === "available") return;
    const target = providerTargetOf(row);
    await open(
      target === undefined ? { kind: "current" } : { kind: "saved", target },
      providerLabel(row.providerId),
    );
  };

  useInput(
    (input, key) => {
      if (busy || form !== undefined) return;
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
      const row = rows[selected];
      if (row === undefined) return;
      if (input === "e") {
        void editRow(row);
        return;
      }
      if (!key.return) return;
      void chooseRow(row);
    },
    { isActive: !busy && form === undefined },
  );

  const saveForm = async (input: ProviderSaveInput): Promise<void> => {
    await save(input);
    setForm(undefined);
    await refresh();
  };

  const backToList = (): void => {
    setForm(undefined);
    void refresh();
  };

  if (form !== undefined) {
    const formLabel = form.kind === "ready" ? form.data.label : form.label;
    return (
      <PanelFrame
        description={
          form.kind === "ready" && !form.data.canEditKey
            ? "编辑模型；API Key 由 host 管理。"
            : "编辑端点、模型与 Key；目录厂商端点只读。"
        }
        footer={form.kind === "loading" ? "正在读取配置…" : undefined}
        title={`厂商 · ${formLabel}`}
      >
        {form.kind === "loading" ? <Text dimColor>正在读取配置…</Text> : null}
        {form.kind === "error" ? (
          <Box flexDirection="column">
            <Text color={TUI_THEME.error}>{form.message}</Text>
            <Box marginTop={1}>
              <Text dimColor>Esc 返回列表</Text>
            </Box>
          </Box>
        ) : null}
        {form.kind === "ready" ? (
          <ProviderForm cancel={backToList} data={form.data} save={saveForm} />
        ) : null}
      </PanelFrame>
    );
  }

  const footer = busy
    ? "正在处理厂商…"
    : "↑/↓ 选择 · Enter 切换/配置 · e 编辑当前项或已保存项 · Esc 关闭";

  return (
    <PanelFrame
      description="选择厂商：已保存的直接切换；当前项、未配置项打开表单编辑。"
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
    </PanelFrame>
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}
