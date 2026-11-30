/**
 * 设置 →「语音识别」的云端 provider 表单：供应商、协议（仅自定义）、端点/模型与 Key。
 *
 * 表单只持有本地交互；保存与读取已存 Key 由父级经 DesktopBridge 完成，
 * Key 明文由父级回填到掩码输入框，点「显示」切换可见性；本组件不缓存、不写日志。
 */
import {
  ASR_PROVIDER_CATALOG,
  type AsrProviderConfig,
  findAsrProviderPreset,
} from "@answra/shared";
import { ChevronDown, Eye, EyeOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ASR_PROTOCOL_LABELS } from "../../asr/labels";
import {
  ASR_PROTOCOLS,
  type AsrProviderFormState,
  applyPreset,
  CUSTOM_PRESET_VALUE,
  selectCustom,
  selectProtocol,
} from "../../asr/providerDraft";
import { ProviderVendorIcon } from "../../providerIcons";
import { IconButton } from "../controls/IconButton";
import { SurfaceButton } from "../controls/SurfaceButton";
import { Tooltip } from "../controls/Tooltip";

interface AsrProviderFormProps {
  form: AsrProviderFormState;
  provider: AsrProviderConfig | null;
  busy: boolean;
  revealed: boolean;
  notice: string;
  onChange: (next: AsrProviderFormState) => void;
  onSave: () => void;
  onClear: () => void;
  onRevealKey: () => void;
  onOpenApiKey?: (url: string) => void;
}

export function AsrProviderForm({
  form,
  provider,
  busy,
  revealed,
  notice,
  onChange,
  onSave,
  onClear,
  onRevealKey,
  onOpenApiKey,
}: AsrProviderFormProps) {
  const preset = form.presetId === null ? undefined : findAsrProviderPreset(form.presetId);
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

  function update(patch: Partial<AsrProviderFormState>): void {
    onChange({ ...form, ...patch });
  }

  function selectVendor(value: string): void {
    setMenuOpen(false);
    if (value === CUSTOM_PRESET_VALUE) {
      onChange(selectCustom(form));
      return;
    }
    const selected = findAsrProviderPreset(value);
    if (selected === undefined) return;
    onChange(applyPreset(selected, form));
  }

  const vendorLabel = preset?.label ?? "自定义";

  return (
    <div className="setting-asr-form">
      <div className="setting-field">
        <span>供应商</span>
        <div className="setting-asr-vendor" ref={pickerRef}>
          <button
            aria-expanded={menuOpen}
            aria-haspopup="listbox"
            aria-label="ASR 供应商"
            className="setting-asr-vendor-trigger"
            disabled={busy}
            onClick={() => setMenuOpen((open) => !open)}
            type="button"
          >
            <ProviderVendorIcon presetId={form.presetId} />
            <span>{vendorLabel}</span>
            <ChevronDown aria-hidden="true" className="setting-asr-vendor-chevron" size={14} />
          </button>
          {menuOpen && (
            <div aria-label="ASR 供应商" className="setting-asr-vendor-menu" role="listbox">
              {ASR_PROVIDER_CATALOG.map((item) => (
                <button
                  aria-selected={form.presetId === item.id}
                  className="setting-asr-vendor-option"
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
                aria-selected={form.presetId === null}
                className="setting-asr-vendor-option"
                onClick={() => selectVendor(CUSTOM_PRESET_VALUE)}
                role="option"
                type="button"
              >
                <ProviderVendorIcon presetId={null} />
                <span>自定义</span>
              </button>
            </div>
          )}
        </div>
      </div>
      {form.presetId === null && (
        <div className="setting-row">
          <span>
            <strong>协议</strong>
          </span>
          <span className="setting-source-switch">
            {ASR_PROTOCOLS.map((protocol) => (
              <SurfaceButton
                aria-pressed={form.protocol === protocol}
                className="setting-source-option"
                disabled={busy}
                key={protocol}
                onClick={() => onChange(selectProtocol(form, protocol))}
                size="sm"
              >
                {ASR_PROTOCOL_LABELS[protocol]}
              </SurfaceButton>
            ))}
          </span>
        </div>
      )}
      {form.presetId === null && (
        <label className="setting-field">
          <span>端点地址</span>
          <input
            autoComplete="off"
            onChange={(event) => update({ baseUrl: event.target.value })}
            placeholder="https://api.example.com/v1"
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
          placeholder="mimo-v2.5-asr"
          spellCheck={false}
          value={form.model}
        />
      </label>
      <div className="setting-field">
        <span className="setting-field-head">
          <label htmlFor="asr-api-key">API Key{provider?.hasApiKey ? "（已保存）" : ""}</label>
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
            id="asr-api-key"
            onChange={(event) => update({ apiKey: event.target.value })}
            placeholder={provider?.hasApiKey ? "留空沿用已保存的 Key" : "必填"}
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
          {notice || (provider === null ? "尚未配置" : "已配置")}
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
          {provider !== null && (
            <SurfaceButton disabled={busy} onClick={onClear} size="sm" variant="quiet">
              清除
            </SurfaceButton>
          )}
        </span>
      </div>
    </div>
  );
}
