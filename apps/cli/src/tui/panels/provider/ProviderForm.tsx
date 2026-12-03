/** `/provider` 厂商表单：端点、Chat/Answer 模型与 Key 的行内编辑；只编排 UI 状态。 */
import { Box, Text, useInput, useWindowSize } from "ink";
import { useState } from "react";
import { POINTER, TUI_THEME } from "../../chrome/theme";
import { PromptInput } from "../../composer/PromptInput";
import {
  displayProviderValue,
  maskApiKeyForInput,
  PROVIDER_FORM_LABELS,
  type ProviderFormData,
  type ProviderFormField,
  type ProviderFormValues,
  type ProviderSaveInput,
  providerBaseUrlLocked,
  providerFieldHint,
  providerFormFields,
  providerFormFromData,
  providerSaveInput,
  validateProviderForm,
} from "./providerFormModel";

const LABEL_COLUMNS = 20;
const PANEL_PADDING_COLUMNS = 4;

export function ProviderForm({
  data,
  save,
  cancel,
}: {
  data: ProviderFormData;
  save(input: ProviderSaveInput): Promise<void>;
  cancel(): void;
}) {
  const { columns } = useWindowSize();
  const fields = providerFormFields(data);
  const valueColumns = Math.max(1, columns - LABEL_COLUMNS - PANEL_PADDING_COLUMNS);
  const [values, setValues] = useState<ProviderFormValues>(() => providerFormFromData(data));
  const [index, setIndex] = useState(0);
  const [editing, setEditing] = useState<ProviderFormField>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [revealApiKey, setRevealApiKey] = useState(false);

  const baseUrlLocked = providerBaseUrlLocked(data);

  const persist = async (next: ProviderFormValues): Promise<void> => {
    const invalid = validateProviderForm(next, data);
    if (invalid !== undefined) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await save(providerSaveInput(next, data));
      setBusy(false);
    } catch (cause) {
      setBusy(false);
      setError(messageOf(cause));
    }
  };

  const openField = (field: ProviderFormField): void => {
    if (field === "baseUrl" && baseUrlLocked) return;
    setError(undefined);
    setRevealApiKey(false);
    setEditing(field);
  };

  useInput(
    (input, key) => {
      if (busy) return;
      if (key.escape) {
        cancel();
        return;
      }
      if (key.ctrl && input === "s") {
        void persist(values);
        return;
      }
      if (fields.length === 0) return;
      if (key.upArrow) {
        setIndex((current) => (current - 1 + fields.length) % fields.length);
        return;
      }
      if (key.downArrow) {
        setIndex((current) => (current + 1) % fields.length);
        return;
      }
      if (!key.return) return;
      const field = fields[Math.min(index, fields.length - 1)];
      if (field !== undefined) openField(field);
    },
    { isActive: editing === undefined && !busy },
  );

  return (
    <Box flexDirection="column">
      <Text bold>{data.label}</Text>
      {data.apiKeyManagedRemotely === true ? (
        <Text dimColor>API Key 由 host 管理，请在 host 机器上运行 /provider 配置。</Text>
      ) : null}
      <Box flexDirection="column" marginTop={1}>
        {fields.map((field, rowIndex) => {
          const focused = rowIndex === index && editing === undefined;
          const isEditing = editing === field;
          const locked = field === "baseUrl" && baseUrlLocked;
          return (
            <Box key={field}>
              <Box width={LABEL_COLUMNS}>
                <Text color={focused ? TUI_THEME.suggestion : TUI_THEME.text}>
                  {focused ? POINTER : " "} {PROVIDER_FORM_LABELS[field]}
                </Text>
              </Box>
              {isEditing ? (
                <Box width={valueColumns}>
                  <PromptInput
                    key={field}
                    active
                    allowEmptySubmit
                    busy={busy}
                    columns={valueColumns}
                    commandsEnabled={false}
                    exitOnCtrlC={false}
                    historyEnabled={false}
                    idleHint={providerFieldHint(field, data)}
                    initialValue={values[field]}
                    marginTop={0}
                    maxVisibleLines={1}
                    onEscape={() => {
                      setEditing(undefined);
                      setError(undefined);
                      setRevealApiKey(false);
                    }}
                    onSubmit={(value) => {
                      setValues((current) => ({ ...current, [field]: value }));
                      setEditing(undefined);
                    }}
                    onToggleSecret={
                      field === "apiKey" ? () => setRevealApiKey((value) => !value) : undefined
                    }
                    secret={field === "apiKey" && !revealApiKey}
                    secretMask={field === "apiKey" ? maskApiKeyForInput : undefined}
                    showBorder={false}
                    showHints={false}
                    showPointer={false}
                  />
                </Box>
              ) : (
                <Box width={valueColumns}>
                  <Text
                    color={locked ? TUI_THEME.inactive : focused ? TUI_THEME.suggestion : undefined}
                    wrap="truncate"
                  >
                    {displayProviderValue(field, values, data, revealApiKey)}
                  </Text>
                </Box>
              )}
            </Box>
          );
        })}
      </Box>
      {error === undefined ? null : (
        <Box marginTop={1}>
          <Text color={TUI_THEME.error}>{error}</Text>
        </Box>
      )}
      <Box marginTop={1}>
        <Text dimColor>
          {busy
            ? "正在保存…"
            : editing !== undefined
              ? "Enter 确认 · Esc 取消编辑"
              : baseUrlLocked
                ? "Enter 修改 · Ctrl+S 保存 · Esc 取消；端点由厂商决定"
                : "Enter 修改 · Ctrl+S 保存 · Esc 取消"}
        </Text>
      </Box>
    </Box>
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}
