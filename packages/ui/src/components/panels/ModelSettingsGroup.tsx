/**
 * 设置 →「模型」分组：来源二选一（本地模型 / 云端订阅），本地分支是厂商表单。
 *
 * 读取、保存与已存 Key 回填都走 DesktopBridge；本组件只做视图状态。
 */
import type { DesktopBridge, ModelSettingsView, ModelSource } from "@answra/shared";
import { useEffect, useState } from "react";
import {
  blankForm,
  draftOfForm,
  formOfView,
  type ModelProviderFormState,
} from "../../model/providerDraft";
import { SurfaceButton } from "../controls/SurfaceButton";
import { ChatProviderForm } from "./ChatProviderForm";

export function ModelSettingsGroup({ bridge }: { bridge?: DesktopBridge }) {
  const [view, setView] = useState<ModelSettingsView | null>(null);
  const [source, setSource] = useState<ModelSource>("cloud");
  const [form, setForm] = useState<ModelProviderFormState>(() => blankForm());
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const getModelSettings = bridge?.getModelSettings;
  const revealModelApiKey = bridge?.revealModelApiKey;

  useEffect(() => {
    if (!getModelSettings) return;
    let cancelled = false;
    void (async () => {
      try {
        const next = await getModelSettings();
        let nextForm = formOfView(next);
        // 回填 Key 后再渲染表单，避免先空框再跳成有值。
        if (revealModelApiKey) {
          try {
            const result = await revealModelApiKey();
            if (result.apiKey !== null) nextForm = { ...nextForm, apiKey: result.apiKey };
          } catch {
            if (!cancelled) setError("无法读取系统中的 API Key，如需更换请重新填写");
          }
        }
        if (cancelled) return;
        setView(next);
        setSource(next.source);
        setForm(nextForm);
      } catch (reason) {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "无法读取模型配置");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [getModelSettings, revealModelApiKey]);

  // 读取完成前不渲染标题：打包版 localAvailable=false 时整块不出现，避免空壳闪一下。
  if (!getModelSettings) return null;
  if (view === null) {
    // 读取失败时必须让用户看到原因；直接 return null 会让整个「模型」分组静默消失。
    if (!error) return null;
    return (
      <section className="settings-group">
        <h2>模型</h2>
        <p className="setting-error" role="alert">
          {error}
        </p>
      </section>
    );
  }
  if (!view.localAvailable) return null;

  const saveSettings = bridge?.saveModelSettings;
  const current = view;
  const savedProviderMatches = current.providerId === form.providerId;

  async function apply(next: ModelSource, state: ModelProviderFormState): Promise<boolean> {
    if (!saveSettings) {
      setSource(next);
      return true;
    }
    setBusy(true);
    setError("");
    try {
      const saved = await saveSettings(draftOfForm(state, next));
      setView(saved);
      setSource(saved.source);
      setForm((value) => ({ ...formOfView(saved), apiKey: value.apiKey }));
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存模型设置失败");
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** 切来源即生效；本地端点/模型为空时只展开表单，等用户填完再保存。 */
  function selectSource(next: ModelSource): void {
    if (next === source) return;
    if (next === "local" && (!form.baseUrl.trim() || !form.model.trim())) {
      setSource("local");
      return;
    }
    void apply(next, form);
  }

  async function save(): Promise<void> {
    if (!(await apply(source, form))) return;
    setRevealed(false);
  }

  async function clear(): Promise<void> {
    if (!bridge?.clearModelSettings) return;
    setBusy(true);
    setError("");
    try {
      const saved = await bridge.clearModelSettings();
      setView(saved);
      setSource(saved.source);
      setForm({ ...formOfView(saved), apiKey: "" });
      setRevealed(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "清除失败");
    } finally {
      setBusy(false);
    }
  }

  async function revealKey(): Promise<void> {
    if (revealed) {
      setRevealed(false);
      return;
    }
    // 存储的 Key 属于旧 provider：换了厂商就不能拿它的明文去填新表单。
    if (form.apiKey !== "" || !savedProviderMatches || !revealModelApiKey) {
      setRevealed(form.apiKey !== "");
      return;
    }
    setError("");
    try {
      const key = (await revealModelApiKey()).apiKey;
      if (key === null) {
        setError("尚未存储 API Key");
        return;
      }
      setForm((value) => ({ ...value, apiKey: key }));
      setRevealed(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法读取系统中的 API Key");
    }
  }

  return (
    <section className="settings-group">
      <h2>模型</h2>
      <div className="setting-row">
        <span>
          <strong>模型来源</strong>
        </span>
        <span className="setting-source-switch">
          <SurfaceButton
            aria-pressed={source === "local"}
            className="setting-source-option"
            disabled={busy}
            onClick={() => selectSource("local")}
            size="sm"
          >
            本地模型
          </SurfaceButton>
          <SurfaceButton
            aria-pressed={source === "cloud"}
            className="setting-source-option"
            disabled={busy}
            onClick={() => selectSource("cloud")}
            size="sm"
          >
            云端订阅
          </SurfaceButton>
        </span>
      </div>
      {source === "local" && (
        <ChatProviderForm
          busy={busy}
          configured={current.configured && savedProviderMatches}
          form={form}
          hasSavedKey={savedProviderMatches}
          onChange={setForm}
          onClear={() => void clear()}
          onOpenApiKey={
            bridge?.openExternal === undefined
              ? undefined
              : (url) => void bridge.openExternal?.(url)
          }
          onRevealKey={() => void revealKey()}
          onSave={() => void save()}
          revealed={revealed}
        />
      )}
      {error && (
        <p className="setting-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
