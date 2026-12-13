/**
 * 设置 →「模型」分组：来源二选一（本地模型 / 云端订阅），本地分支是厂商表单。
 *
 * 读取、保存与已存 Key 回填都走 DesktopBridge；本组件只做视图状态。
 */
import {
  CUSTOM_CHAT_PROVIDER_ID,
  type DesktopBridge,
  findChatProviderPreset,
  type ModelSettingsView,
  type ModelSource,
  type SavedModelSummary,
} from "@answra/shared";
import { useEffect, useState } from "react";
import {
  applyPreset,
  blankForm,
  draftOfForm,
  formOfView,
  type ModelProviderFormState,
  savedEntryFor,
  selectCustom,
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
  if (!view.localAvailable) {
    return (
      <section className="settings-group">
        <h2>模型</h2>
        <div className="setting-row">
          <span>
            <strong>模型来源</strong>
          </span>
          <span className="setting-value">云端订阅</span>
        </div>
      </section>
    );
  }

  const saveSettings = bridge?.saveModelSettings;
  const listModelIds = bridge?.listModelIds;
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
      setForm((value) => ({
        ...formOfView(saved),
        // Key 属于厂商：切来源或切厂商后旧输入框里的 Key 不能跟着新表单走，
        // 否则下一次保存会把 A 家的 Key 写到 B 家的 account。
        apiKey: value.providerId === saved.providerId ? value.apiKey : "",
      }));
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存模型设置失败");
      return false;
    } finally {
      setBusy(false);
    }
  }

  /**
   * 回填当前选中厂商已保存的 Key：切换后输入框不再是空的，眼睛点开就能看。
   *
   * 只在输入框仍为空时写入：用户刚手填的新 Key 不能被异步回来的旧值覆盖；
   * 也不在厂商已经切走时写入，避免把 A 家的 Key 落到 B 家的表单里。
   */
  async function fillSavedKey(expected: { providerId: string; baseUrl: string }): Promise<void> {
    const reveal = revealModelApiKey;
    if (!reveal) return;
    try {
      const key = (await reveal()).apiKey;
      if (key === null) return;
      setForm((value) =>
        value.providerId === expected.providerId &&
        value.baseUrl === expected.baseUrl &&
        value.apiKey === ""
          ? { ...value, apiKey: key }
          : value,
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法读取系统中的 API Key");
    }
  }

  /**
   * 切来源即生效；本地端点/模型为空时只展开表单，等用户填完再保存。
   *
   * 切到云端提交磁盘上的当前配置，不提交表单草稿：此时表单可能是一个刚选中、
   * 还没填完的厂商，把它的端点写进配置会产生端点与模型不成对的坏数据。
   */
  function selectSource(next: ModelSource): void {
    if (next === source) return;
    if (next === "local" && (!form.baseUrl.trim() || !form.model.trim())) {
      setSource("local");
      return;
    }
    void apply(next, next === "cloud" ? formOfView(current) : form).then((ok) => {
      // 回到本地来源等于回到磁盘上的当前厂商：Key 一并回填，保持与厂商下拉一致。
      if (ok && next === "local") {
        void fillSavedKey({ providerId: current.providerId, baseUrl: current.baseUrl });
      }
    });
  }

  /**
   * 切回已保存的厂商：直接激活磁盘上的配置，模型 ID 与 Key 都不用重填。
   *
   * 只提交身份，不提交表单里的端点或模型，避免目标条目的答题模型被覆盖。
   */
  async function activateSaved(
    target: SavedModelSummary,
    activate: NonNullable<DesktopBridge["activateModelSaved"]>,
  ): Promise<void> {
    setBusy(true);
    setError("");
    try {
      const next = await activate({ providerId: target.providerId, baseUrl: target.baseUrl });
      setView(next);
      setSource(next.source);
      setForm({ ...formOfView(next), apiKey: "" });
      setRevealed(false);
      await fillSavedKey({ providerId: next.providerId, baseUrl: next.baseUrl });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "切换模型配置失败");
    } finally {
      setBusy(false);
    }
  }

  /**
   * 供应商下拉的选择入口：已保存的直接切换，当前项回到持久化配置，其余按新厂商清空。
   *
   * 不把上一家的表单值当成新厂商的配置：那会在保存时覆盖另一条已保存条目。
   */
  function selectVendor(providerId: string): void {
    if (providerId === form.providerId) return;
    setRevealed(false);
    if (providerId === current.providerId && current.configured) {
      setForm({ ...formOfView(current), apiKey: "" });
      void fillSavedKey({ providerId: current.providerId, baseUrl: current.baseUrl });
      return;
    }
    // 已保存列表只由支持激活的宿主返回；旧宿主没有列表时按未保存厂商处理。
    const activate = bridge?.activateModelSaved;
    if (activate !== undefined) {
      const saved = savedEntryFor(current.saved ?? [], providerId);
      if (saved !== undefined) {
        void activateSaved(saved, activate);
        return;
      }
    }
    const preset =
      providerId === CUSTOM_CHAT_PROVIDER_ID ? undefined : findChatProviderPreset(providerId);
    setForm(preset === undefined ? selectCustom(form) : applyPreset(preset, form));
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
          onListModels={
            listModelIds === undefined
              ? undefined
              : async (request) => (await listModelIds(request)).models
          }
          onSelectVendor={selectVendor}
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
