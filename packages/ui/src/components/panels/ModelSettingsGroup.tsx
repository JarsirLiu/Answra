/**
 * 设置 →「模型」分组：来源二选一（本地模型 / 云端订阅），本地分支是厂商表单。
 *
 * 读取、保存与已存 Key 回填都走 DesktopBridge；本组件只做视图状态。
 */
import type {
  DesktopBridge,
  ModelSettingsView,
  ModelSource,
  SavedModelSummary,
} from "@answra/shared";
import { findChatProviderPreset } from "@answra/shared";
import { useEffect, useState } from "react";
import {
  blankForm,
  CUSTOM_PROVIDER_LABEL,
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
  const [notice, setNotice] = useState("");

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
            if (!cancelled) setNotice("无法读取已保存的 API Key，如需更换请重新填写");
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
  if (!getModelSettings || view === null || !view.localAvailable) return null;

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
    setNotice("");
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
    setNotice("已保存");
  }

  async function clear(): Promise<void> {
    if (!bridge?.clearModelSettings) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const saved = await bridge.clearModelSettings();
      setView(saved);
      setSource(saved.source);
      setForm({ ...formOfView(saved), apiKey: "" });
      setRevealed(false);
      setNotice("已清除本地配置");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "清除失败");
    } finally {
      setBusy(false);
    }
  }

  /** 切换已保存的厂商：只提交身份，主进程按 account 取各自的 Key。 */
  async function activateSaved(target: SavedModelSummary): Promise<void> {
    const activate = bridge?.activateModelSaved;
    if (!activate) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await activate({
        providerId: target.providerId,
        baseUrl: target.baseUrl,
      });
      setView(next);
      setSource(next.source);
      // 切换后 Key 输入框留空：点开明文会读新厂商自己的 account。
      setForm({ ...formOfView(next), apiKey: "" });
      setRevealed(false);
      setNotice("已切换");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "切换模型配置失败");
    } finally {
      setBusy(false);
    }
  }

  async function revealKey(): Promise<void> {
    if (revealed) {
      setRevealed(false);
      return;
    }
    // 已保存的 Key 属于旧 provider：换了厂商就不能拿它的明文去填新表单。
    if (form.apiKey !== "" || !savedProviderMatches || !revealModelApiKey) {
      setRevealed(form.apiKey !== "");
      return;
    }
    setError("");
    try {
      const key = (await revealModelApiKey()).apiKey;
      if (key === null) {
        setError("没有已保存的 API Key");
        return;
      }
      setForm((value) => ({ ...value, apiKey: key }));
      setRevealed(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法读取已保存的 API Key");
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
          notice={notice}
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
      {source === "local" && current.saved.length > 0 && (
        <div className="setting-row setting-saved-models">
          <span>
            <strong>已保存</strong>
          </span>
          <span className="setting-saved-list">
            {current.saved.map((item) => (
              <SurfaceButton
                className="setting-saved-option"
                disabled={busy}
                key={`${item.providerId}:${item.baseUrl}`}
                onClick={() => void activateSaved(item)}
                size="sm"
                title={item.baseUrl}
              >
                {providerLabel(item.providerId)} · {item.model}
              </SurfaceButton>
            ))}
          </span>
        </div>
      )}
      {error && (
        <p className="setting-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** 列表里只显示厂商名与模型：端点放在 title，避免长地址撑破布局。 */
function providerLabel(providerId: string): string {
  return findChatProviderPreset(providerId)?.label ?? CUSTOM_PROVIDER_LABEL;
}
