# Note：TTS 设置页回填已保存的 API Key（默认掩码）

状态：已实施

## 问题

设置 → 语音合成的 API Key 输入框初始为空，只显示占位文案「留空沿用已保存的 Key」。用户看不出 Key 到底保存没保存、保存的是哪一个；旁边的模型 ID、音色 ID 都直接显示已保存值，只有 Key 是空的，体验不一致。此前要显式点「显示」才会经 `RevealApiKey` 回读明文。

## 影响表面

- 用户行为：打开设置页即可在 Key 输入框看到已保存 Key 的掩码占位，不再有空框 + 提示文案；点「显示」切换明文/掩码。
- 安全边界：Key 明文仍只存在于渲染层内存与 OS keychain，`TtsSettingsView`（IPC 摘要）继续不含 Key；不写盘、不进日志。
- `revealTtsApiKey` 的调用时机从「用户点显示」变为「打开设置即调用一次」。

## 涉及范围

- `packages/ui/src/components/panels/TtsSettingsGroup.tsx`：读取设置后主动回填 Key；眼睛按钮在已有值时只切换可见性。
- `packages/ui/src/tts/providerDraft.ts`、`packages/ui/src/components/panels/TtsProviderForm.tsx`：更新 Key 回填与掩码的注释契约。
- `packages/ui/test/tts/TtsSettingsGroup.test.tsx`：锁住回填、默认掩码、眼睛切换、未配置不回读、保存后仍回显。
- 相关 Note：[TTS 设置简化为单一 provider](2026-11-28-tts-provider-settings.md)（原文「显式点显示才回读明文」由本 Note 取代）。

## 决定

1. **打开设置即回填**：`getTtsSettings` 返回已保存 provider 后，紧接着调用一次 `revealTtsApiKey(provider.id)`，把明文写进表单的 `apiKey`，等回填完成后再渲染表单，避免用户看到「先空后有」的中间态。
2. **默认掩码**：回填后 `revealed` 保持 `false`，输入框是 `type="password"`，用户看到的是有值的掩码框，不是 placeholder。点「显示」才切成明文。用户选的是「回填但默认掩码」，与 CLI `/config` 从 keychain 回填、默认掩码、显式切换的既有约定一致。
3. **眼睛按钮不再每次读 keychain**：已有回填值时只翻转 `revealed`；仅当回填失败或切换厂商导致值为空时才重试读取，避免重复 keychain 访问。
4. **失败不阻塞页面**：回读 Key 失败时保留空字段并显示错误提示，设置页其余部分照常可用。
5. **厂商身份仍决定 Key 归属**：回填只针对 `view.provider.id`；切换厂商会清空 Key，`savedProvider` 失配后不再显示「（已保存）」，防止旧 Key 串到新厂商。保存成功后保留当前 `apiKey`（已写入新 id 的 keychain），不用不含 Key 的 settings 摘要覆盖掉它。

## 曾考虑的替代方案

- **把 Key 放进 `TtsSettingsView` 一起返回**：舍弃。会扩大 secret 的 IPC 暴露面，与 `TtsChannels.GetSettings`「不含任何 Key 明文」的契约冲突；专用的 `RevealApiKey` 已经是正确的读取边界。
- **打开设置就明文显示（和模型 ID 完全一样）**：舍弃。用户确认要默认掩码；明文常驻在悬浮设置面板上，肩屏/录屏时容易泄露。
- **保留空框 + placeholder，只把提示改得更明确**：舍弃。用户明确要求回显，提示文案解决不了「看不出是否已保存」。

## 后果与防回退

- `revealTtsApiKey` 变成打开设置页的常规调用；实现里若改回「只在点击时读」，测试会失败。
- 渲染层内存里会有 Key 明文（点击「显示」后本来也会）；不得把它写进 `config.json`、日志、事件或任何跨进程摘要。
- 回填按 provider id 对齐；新增可切换的 TTS 身份来源时必须同步 `savedProvider` 匹配，否则会把 Key 显示到错误的厂商下。
- 保存后不能被 `formOfProvider`（不含 Key）覆盖 `apiKey`，否则用户刚保存的 Key 会「消失」。

## 验证

- `packages/ui/test/tts/TtsSettingsGroup.test.tsx`：已保存 provider 打开后输入框有值且 `type=password`；点显示变 `type=text`、再点隐藏回 `password`；未配置 provider 不调用 `revealTtsApiKey`；保存后输入框仍保留 Key；清除后为空。
- `pnpm verify` 与 `pnpm notes:check` 通过。
