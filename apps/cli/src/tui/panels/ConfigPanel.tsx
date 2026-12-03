/** `/config` 面板：可搜索设置列表与行内编辑；只编排 TUI 状态，I/O 由宿主端口注入。 */
import { Text, useInput } from "ink";
import { useEffect, useRef, useState } from "react";
import { PanelFrame } from "../chrome/PanelFrame";
import { TUI_THEME } from "../chrome/theme";
import { ConfigList } from "./ConfigList";
import {
  CONFIG_FIELDS,
  type ConfigDraft,
  type ConfigField,
  type ConfigFormValues,
  type ConfigPanelData,
  type ConfigSaveInput,
  configFormFromData,
  configSaveInput,
  validateConfigForm,
} from "./configForm";
import { configPanelFooter, filterConfigRows } from "./configPresentation";

type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly data: ConfigPanelData; readonly values: ConfigFormValues }
  | { readonly kind: "error"; readonly message: string };

export function ConfigPanel({
  load,
  save,
  close,
  initial,
}: {
  load(): Promise<ConfigPanelData>;
  save(input: ConfigSaveInput): Promise<void>;
  close(reason?: "saved" | "dismissed"): void;
  /** 打开面板时的预填与焦点；只在首次加载时生效。 */
  initial?: ConfigDraft;
}) {
  const initialRef = useRef(initial);
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [searchMode, setSearchMode] = useState(true);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [editing, setEditing] = useState<ConfigField>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [revealApiKey, setRevealApiKey] = useState(false);

  useEffect(() => {
    let alive = true;
    load()
      .then((data) => {
        if (!alive) return;
        const draft = initialRef.current;
        setState({ kind: "ready", data, values: configFormFromData(data, draft) });
        if (draft?.focus === undefined) return;
        setSearchMode(false);
        setIndex(Math.max(0, CONFIG_FIELDS.indexOf(draft.focus)));
        if (draft.focus === "apiKey" && data.apiKeyManagedRemotely === true) return;
        setEditing(draft.focus);
      })
      .catch((cause: unknown) => {
        if (alive) setState({ kind: "error", message: messageOf(cause) });
      });
    return () => {
      alive = false;
    };
  }, [load]);

  const rows = filterConfigRows(query, {
    hideApiKey: state.kind === "ready" && state.data.apiKeyManagedRemotely === true,
  });
  const selectedRow = rows[Math.min(index, Math.max(0, rows.length - 1))];

  useEffect(() => {
    if (selectedRow?.field !== "apiKey") setRevealApiKey(false);
  }, [selectedRow?.field]);

  const updateValue = (field: ConfigField, value: string): void => {
    setState((current) =>
      current.kind === "ready"
        ? { ...current, values: { ...current.values, [field]: value } }
        : current,
    );
  };

  const persist = async (values: ConfigFormValues): Promise<void> => {
    if (state.kind !== "ready") return;
    const invalid = validateConfigForm(values);
    if (invalid !== undefined) {
      setError(invalid);
      setSearchMode(false);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await save(configSaveInput(values, state.data.apiKey));
      setBusy(false);
      close("saved");
    } catch (cause) {
      setBusy(false);
      setError(messageOf(cause));
    }
  };

  const openField = (field: ConfigField): void => {
    setError(undefined);
    setRevealApiKey(false);
    setEditing(field);
  };

  useInput(
    (input, key) => {
      if (busy) return;
      if (state.kind !== "ready") {
        if (key.escape) close("dismissed");
        return;
      }
      if (editing !== undefined) return;
      if (searchMode) {
        if (key.escape) {
          if (query === "") setSearchMode(false);
          else {
            setQuery("");
            setIndex(0);
          }
          return;
        }
        if (key.return || key.downArrow) {
          if (rows.length > 0) {
            setSearchMode(false);
            setIndex(0);
          }
          return;
        }
        if (key.upArrow) return;
        if (key.backspace || key.delete) {
          if (query !== "") {
            setQuery(query.slice(0, -1));
            setIndex(0);
          }
          return;
        }
        if (key.ctrl || key.meta || key.tab) return;
        if (input.length > 0) {
          setQuery(query + input);
          setIndex(0);
        }
        return;
      }
      if (key.escape) {
        close("dismissed");
        return;
      }
      if (key.upArrow) {
        if (rows.length > 0) setIndex((index - 1 + rows.length) % rows.length);
        return;
      }
      if (key.downArrow) {
        if (rows.length > 0) setIndex((index + 1) % rows.length);
        return;
      }
      if (input === "/") {
        setSearchMode(true);
        setQuery("");
        setIndex(0);
        return;
      }
      if (key.ctrl && input === "r" && selectedRow?.field === "apiKey") {
        setRevealApiKey((value) => !value);
        return;
      }
      if (key.ctrl && input === "s") {
        void persist(state.values);
        return;
      }
      if ((key.return || key.rightArrow) && selectedRow !== undefined) {
        openField(selectedRow.field);
      }
    },
    { isActive: editing === undefined && !busy },
  );

  const footer = configPanelFooter({
    busy,
    loaded: state.kind === "ready",
    editing,
    searching: searchMode,
    selectedField: selectedRow?.field,
  });

  return (
    <PanelFrame title="模型配置" footer={footer}>
      {state.kind === "loading" ? <Text dimColor>正在读取模型配置…</Text> : null}
      {state.kind === "error" ? <Text color={TUI_THEME.error}>{state.message}</Text> : null}
      {state.kind === "ready" ? (
        <ConfigList
          data={state.data}
          editing={editing}
          error={error}
          index={index}
          query={query}
          revealApiKey={revealApiKey}
          rows={rows}
          searchMode={searchMode}
          values={state.values}
          onCancelEdit={() => {
            setEditing(undefined);
            setError(undefined);
            setRevealApiKey(false);
          }}
          onToggleSecret={() => setRevealApiKey((value) => !value)}
          onUpdate={updateValue}
        />
      ) : null}
    </PanelFrame>
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}
