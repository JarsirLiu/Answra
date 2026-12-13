/**
 * 设置 →「语音合成」分组：单一 provider 表单。
 *
 * 与「模型」分组一致：直接展示供应商、模型、音色与 Key，不需要先「添加 provider」。
 * 没有独立开关：保存 provider 后演练模式自动朗读，未配置即保持文字模式。
 * 表单细节在 `TtsProviderForm`，本组件只持有设置视图与保存流程。
 * Key 明文在打开设置时回填到掩码输入框，点「显示」切换可见性。
 */
import type { DesktopBridge, TtsSettingsPatch, TtsSettingsView } from "@answra/shared";
import { useEffect, useState } from "react";
import {
  blankProviderForm,
  draftOfForm,
  formOfProvider,
  type TtsProviderFormState,
} from "../../tts/providerDraft";
import { TtsProviderForm as TtsProviderFormView } from "./TtsProviderForm";

export function TtsSettingsGroup({ bridge }: { bridge?: DesktopBridge }) {
  const [view, setView] = useState<TtsSettingsView>();
  const [form, setForm] = useState<TtsProviderFormState>(() => blankProviderForm());
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const getSettings = bridge?.getTtsSettings;
  const saveSettings = bridge?.saveTtsSettings;
  const revealApiKey = bridge?.revealTtsApiKey;

  useEffect(() => {
    if (!getSettings) return;
    let cancelled = false;
    void (async () => {
      try {
        const next = await getSettings();
        const provider = next.provider ?? null;
        let nextForm = provider === null ? blankProviderForm() : formOfProvider(provider);
        // 回填 Key 后再渲染表单，避免用户先看到空框再跳成有值。
        if (provider !== null && revealApiKey) {
          try {
            const result = await revealApiKey(provider.id);
            if (result.apiKey !== null) nextForm = { ...nextForm, apiKey: result.apiKey };
          } catch (reason) {
            if (!cancelled)
              setError(reason instanceof Error ? reason.message : "无法读取已保存的 API Key");
          }
        }
        if (cancelled) return;
        setView(next);
        setForm(nextForm);
      } catch (reason) {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "无法读取语音设置");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [getSettings, revealApiKey]);

  if (!getSettings || !saveSettings) return null;
  if (view === undefined) {
    return (
      <section className="settings-group">
        <h2>语音合成</h2>
        <p className="setting-status">正在读取语音设置…</p>
      </section>
    );
  }

  const current = view;
  const save = saveSettings;
  // 切换供应商后 id 会变：旧 Key 不再适用，回填提示与「显示」都必须按当前 id 匹配。
  const savedProvider = current.provider?.id === form.id ? current.provider : null;

  async function apply(patch: TtsSettingsPatch): Promise<TtsSettingsView | undefined> {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await save(patch);
      setView(next);
      return next;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存语音设置失败");
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  async function saveProvider(): Promise<void> {
    const next = await apply({ provider: draftOfForm(form) });
    const saved = next?.provider;
    if (saved == null) return;
    // settings 摘要不含 Key，不能用它覆盖刚保存并回填的明文。
    setForm((value) => ({ ...formOfProvider(saved), apiKey: value.apiKey }));
    setRevealed(false);
    setNotice("已保存");
  }

  async function clearProvider(): Promise<void> {
    const next = await apply({ provider: null });
    if (next === undefined) return;
    setForm(blankProviderForm());
    setRevealed(false);
    setNotice("已清除");
  }

  async function showApiKey(): Promise<void> {
    if (revealed) {
      setRevealed(false);
      return;
    }
    // 打开设置与切换厂商时已回填；只有回填失败或 Key 被清空才重新读 keychain。
    if (form.apiKey !== "" || savedProvider === null || !revealApiKey) {
      setRevealed(true);
      return;
    }
    setError("");
    try {
      const result = await revealApiKey(savedProvider.id);
      const key = result.apiKey;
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

  /**
   * 回填当前选中厂商已保存的 Key：切换后输入框不再是空的，眼睛点开就能看。
   *
   * 只对「当前保存的 provider」读 keychain（keychain 也只保留这一家的 Key），
   * 且只在输入框仍为空时写入，避免覆盖用户手填的新 Key。
   */
  async function fillSavedKey(providerId: string): Promise<void> {
    if (!revealApiKey || current.provider?.id !== providerId) return;
    try {
      const key = (await revealApiKey(providerId)).apiKey;
      if (key === null) return;
      setForm((value) =>
        value.id === providerId && value.apiKey === "" ? { ...value, apiKey: key } : value,
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法读取已保存的 API Key");
    }
  }

  /** 表单变更入口：换厂商时清掉旧 Key 并回填新厂商已保存的 Key。 */
  function changeForm(next: TtsProviderFormState): void {
    const providerChanged = next.id !== form.id;
    setForm(next);
    if (!providerChanged) return;
    setRevealed(false);
    void fillSavedKey(next.id);
  }

  return (
    <section className="settings-group">
      <h2>语音合成</h2>

      <TtsProviderFormView
        busy={busy}
        form={form}
        notice={notice}
        onChange={changeForm}
        onClear={() => void clearProvider()}
        onOpenApiKey={
          bridge?.openExternal === undefined ? undefined : (url) => void bridge.openExternal?.(url)
        }
        onRevealKey={() => void showApiKey()}
        onSave={() => void saveProvider()}
        provider={savedProvider}
        revealed={revealed}
      />

      {error && (
        <p className="setting-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
