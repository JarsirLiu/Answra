/**
 * 设置 →「模型」本地分支的厂商表单：供应商、端点（仅自定义）、模型 ID 与 Key。
 *
 * 表单只持有本地交互；保存与读取已存 Key 由父级经 DesktopBridge 完成，
 * 本组件不缓存、不写日志。
 */
import {
  CHAT_PROVIDER_CATALOG,
  type ChatProviderPreset,
  CUSTOM_CHAT_PROVIDER_ID,
  findChatProviderPreset,
  reasoningOptions,
} from "@answra/shared";
import { Eye, EyeOff } from "lucide-react";
import {
  applyPreset,
  CUSTOM_PROVIDER_LABEL,
  type ModelProviderFormState,
  selectCustom,
  withModelId,
} from "../../model/providerDraft";
import { ProviderVendorIcon } from "../../providerIcons";
import { IconButton } from "../controls/IconButton";
import { Select, type SelectOption } from "../controls/Select";
import { SurfaceButton } from "../controls/SurfaceButton";
import { Tooltip } from "../controls/Tooltip";

interface ChatProviderFormProps {
  form: ModelProviderFormState;
  /** 当前保存的配置是否可用（端点与模型都非空）。 */
  configured: boolean;
  /** 已保存的 Key 是否属于表单里选中的 provider。 */
  hasSavedKey: boolean;
  busy: boolean;
  revealed: boolean;
  onChange: (next: ModelProviderFormState) => void;
  onSave: () => void;
  onClear: () => void;
  onRevealKey: () => void;
  onOpenApiKey?: (url: string) => void;
}

export function ChatProviderForm({
  form,
  configured,
  hasSavedKey,
  busy,
  revealed,
  onChange,
  onSave,
  onClear,
  onRevealKey,
  onOpenApiKey,
}: ChatProviderFormProps) {
  const preset: ChatProviderPreset | undefined =
    form.providerId === CUSTOM_CHAT_PROVIDER_ID
      ? undefined
      : findChatProviderPreset(form.providerId);

  function update(patch: Partial<ModelProviderFormState>): void {
    onChange({ ...form, ...patch });
  }

  function selectVendor(value: string): void {
    if (value === CUSTOM_CHAT_PROVIDER_ID) {
      onChange(selectCustom(form));
      return;
    }
    const selected = findChatProviderPreset(value);
    if (selected === undefined) return;
    onChange(applyPreset(selected, form));
  }

  const vendorOptions: SelectOption<string>[] = [
    ...CHAT_PROVIDER_CATALOG.map((item) => ({
      value: item.id,
      label: item.label,
      icon: <ProviderVendorIcon presetId={item.id} />,
    })),
    {
      value: CUSTOM_CHAT_PROVIDER_ID,
      label: CUSTOM_PROVIDER_LABEL,
      icon: <ProviderVendorIcon presetId={null} />,
    },
  ];
  // 旧配置可能指向已下线的目录 id；这种情况按「自定义」展示，避免触发器空标签。
  const currentVendorId = vendorOptions.some((option) => option.value === form.providerId)
    ? form.providerId
    : CUSTOM_CHAT_PROVIDER_ID;

  return (
    <div className="setting-provider-form">
      <div className="setting-field">
        <span>供应商</span>
        <Select
          ariaLabel="模型供应商"
          disabled={busy}
          onChange={selectVendor}
          options={vendorOptions}
          value={currentVendorId}
        />
      </div>
      {preset === undefined && (
        <label className="setting-field">
          <span>端点地址</span>
          <input
            autoComplete="off"
            onChange={(event) => update({ baseUrl: event.target.value })}
            placeholder="http://127.0.0.1:1234/v1"
            spellCheck={false}
            value={form.baseUrl}
          />
        </label>
      )}
      <label className="setting-field">
        <span>模型 ID</span>
        <input
          autoComplete="off"
          onChange={(event) => onChange(withModelId(form, event.target.value))}
          placeholder="必填"
          spellCheck={false}
          value={form.model}
        />
      </label>
      <div className="setting-field">
        <span>推理强度</span>
        <Select
          ariaLabel="推理强度"
          onChange={(value) => update({ reasoning: value })}
          options={[
            { value: "", label: "默认（厂商决定）" },
            ...reasoningOptions(form.providerId).map((option) => ({
              value: option.level,
              label: option.label,
            })),
          ]}
          value={form.reasoning}
        />
      </div>
      <div className="setting-field">
        <span className="setting-field-head">
          <label htmlFor="model-api-key">API Key</label>
          {preset !== undefined && onOpenApiKey !== undefined && (
            <button
              className="setting-link"
              onClick={() => onOpenApiKey(preset.apiKeyUrl)}
              type="button"
            >
              获取 API Key
            </button>
          )}
        </span>
        <span className="setting-secret-field">
          <input
            autoComplete="off"
            id="model-api-key"
            onChange={(event) => update({ apiKey: event.target.value })}
            placeholder={hasSavedKey ? "留空沿用已保存的 Key" : "粘贴 API Key"}
            spellCheck={false}
            type={revealed ? "text" : "password"}
            value={form.apiKey}
          />
          <Tooltip label={revealed ? "隐藏" : "显示"}>
            <IconButton
              aria-pressed={revealed}
              className="setting-secret-toggle"
              icon={revealed ? EyeOff : Eye}
              label={revealed ? "隐藏密钥" : "显示密钥"}
              onClick={onRevealKey}
              variant="quiet"
            />
          </Tooltip>
        </span>
      </div>
      <div className="setting-model-footer">
        <span className="setting-model-actions">
          <SurfaceButton
            className="setting-action"
            disabled={busy}
            onClick={onSave}
            size="sm"
            variant="primary"
          >
            保存
          </SurfaceButton>
          {configured && (
            <SurfaceButton disabled={busy} onClick={onClear} size="sm" variant="quiet">
              清除
            </SurfaceButton>
          )}
        </span>
      </div>
    </div>
  );
}
