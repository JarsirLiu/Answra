/**
 * 设置 →「模型」本地分支的厂商表单：供应商、端点（仅自定义）、模型 ID 与 Key。
 *
 * 表单只持有本地交互；保存与读取已存 Key 由父级经 DesktopBridge 完成，
 * 本组件不缓存、不写日志。
 */
import {
  answerReasoningOptions,
  CHAT_PROVIDER_CATALOG,
  type ChatProviderPreset,
  CUSTOM_CHAT_PROVIDER_ID,
  findChatProviderPreset,
} from "@answra/shared";
import { ChevronDown, Eye, EyeOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  applyPreset,
  CUSTOM_PROVIDER_LABEL,
  type ModelProviderFormState,
  selectCustom,
} from "../../model/providerDraft";
import { ProviderVendorIcon } from "../../providerIcons";
import { IconButton } from "../controls/IconButton";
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
  notice: string;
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
  notice,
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
  const [menuOpen, setMenuOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const closeOnPointerDown = (event: PointerEvent) => {
      if (pickerRef.current?.contains(event.target as Node)) return;
      setMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("pointerdown", closeOnPointerDown);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnPointerDown);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [menuOpen]);

  function update(patch: Partial<ModelProviderFormState>): void {
    onChange({ ...form, ...patch });
  }

  function selectVendor(value: string): void {
    setMenuOpen(false);
    if (value === CUSTOM_CHAT_PROVIDER_ID) {
      onChange(selectCustom(form));
      return;
    }
    const selected = findChatProviderPreset(value);
    if (selected === undefined) return;
    onChange(applyPreset(selected, form));
  }

  const vendorLabel = preset?.label ?? CUSTOM_PROVIDER_LABEL;

  return (
    <div className="setting-provider-form">
      <div className="setting-field">
        <span>供应商</span>
        <div className="setting-vendor" ref={pickerRef}>
          <button
            aria-expanded={menuOpen}
            aria-haspopup="listbox"
            aria-label="模型供应商"
            className="setting-vendor-trigger"
            disabled={busy}
            onClick={() => setMenuOpen((open) => !open)}
            type="button"
          >
            <ProviderVendorIcon presetId={preset?.id ?? null} />
            <span>{vendorLabel}</span>
            <ChevronDown aria-hidden="true" className="setting-vendor-chevron" size={14} />
          </button>
          {menuOpen && (
            <div aria-label="模型供应商" className="setting-vendor-menu" role="listbox">
              {CHAT_PROVIDER_CATALOG.map((item) => (
                <button
                  aria-selected={form.providerId === item.id}
                  className="setting-vendor-option"
                  key={item.id}
                  onClick={() => selectVendor(item.id)}
                  role="option"
                  type="button"
                >
                  <ProviderVendorIcon presetId={item.id} />
                  <span>{item.label}</span>
                </button>
              ))}
              <button
                aria-selected={form.providerId === CUSTOM_CHAT_PROVIDER_ID}
                className="setting-vendor-option"
                onClick={() => selectVendor(CUSTOM_CHAT_PROVIDER_ID)}
                role="option"
                type="button"
              >
                <ProviderVendorIcon presetId={null} />
                <span>{CUSTOM_PROVIDER_LABEL}</span>
              </button>
            </div>
          )}
        </div>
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
          onChange={(event) => update({ model: event.target.value })}
          placeholder="必填"
          spellCheck={false}
          value={form.model}
        />
      </label>
      <label className="setting-field">
        <span>答题推理</span>
        <select
          onChange={(event) =>
            update({ answerReasoning: event.target.value as typeof form.answerReasoning })
          }
          value={form.answerReasoning}
        >
          <option value="">默认（低）</option>
          {answerReasoningOptions(form.providerId).map((option) => (
            <option key={option.level} value={option.level}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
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
        <span className={notice ? "setting-status setting-status--saved" : "setting-status"}>
          {notice || (configured ? "已配置" : "尚未配置")}
        </span>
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
