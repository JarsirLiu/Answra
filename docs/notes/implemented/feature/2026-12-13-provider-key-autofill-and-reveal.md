# Note：设置页切换厂商回填已保存 Key，统一眼睛入口

状态：已实施

## 问题

在设置页切换供应商后，API Key 输入框会被清空，只剩「留空沿用已保存的 Key」占位符：

- 用户看不出当前厂商到底有没有保存过 Key，也不知道下一步该不该重填；
- 明明有已保存的 Key，还是要先点一次眼睛才知道内容，切换一次就要重新确认一次；
- 模型、ASR、TTS 三处对「切换后 Key 怎么处理」表现不一致，ASR/TTS 的输入框为空时眼睛点开也没有内容。

## 涉及范围

- 代码/模块：
  - `packages/ui/src/components/panels/ModelSettingsGroup.tsx`：切换已保存厂商、切回当前厂商、从云端回到本地时回填当前厂商的 Key。
  - `packages/ui/src/components/panels/AsrSettingsGroup.tsx`、`TtsSettingsGroup.tsx`：表单变更入口按厂商 id 判断，切回已保存 provider 时回填 Key。
  - `ChatProviderForm.tsx`、`AsrProviderForm.tsx`、`TtsProviderForm.tsx`：眼睛只在「有已保存 Key 或输入框已有内容」时渲染。
  - `packages/ui/test/FloatingBarApp.settings.test.tsx`、`test/asr/AsrSettingsGroup.test.tsx`、`test/tts/TtsSettingsGroup.test.tsx`：锁定回填、掩码与眼睛条件。
- UI/进程/协议/持久化表面：只改渲染层的 Key 回填与显示条件；不改 keychain account、IPC 载荷或保存语义。Key 明文仍只保存在渲染层内存，输入框默认 `type="password"`。
- 相关 Note：[桌面供应商切换复用已保存配置](2026-12-13-desktop-saved-provider-activation.md)。

## 影响表面

- 模型：切到已保存厂商（激活）、切回当前厂商、从云端回到本地，都会把该厂商已保存的 Key 回填到掩码输入框；眼睛点开即可查看，无需先保存。
- ASR / TTS：切回当前已保存的 provider 时回填；切到未保存 provider 仍清空（keychain 只保留当前 provider 的一份 Key）。
- 三处统一：输入框为空且没有已保存 Key 时不显示眼睛；有 Key 或用户已输入时才显示。

## 决定

**切换后自动回填「当前厂商已保存的 Key」，而不是继续留空。** 回填只发生在输入框仍为空时，避免覆盖用户刚手填的新 Key；异步返回时校验厂商身份（模型用 `providerId + baseUrl`，ASR/TTS 用 `id`），厂商已切走就丢弃结果。眼睛入口的条件统一为「有已保存 Key 或输入框非空」；没有 Key 的空框不再渲染一个点开也没有内容的按钮。

回填读的是「当前保存的厂商」的 Key：模型由 `revealModelApiKey()` 读当前激活配置；ASR/TTS 的 keychain 只保留当前 provider 的一份 Key，因此只对 `current.provider.id === form.id` 读取，不为其它厂商发无效 IPC。

## 曾考虑的替代方案

- **保持「留空沿用」，只把眼睛改成按选中厂商读取：** 舍弃。ASR/TTS 的 keychain 在保存新 provider 时会清掉上一家的 Key，未保存的厂商根本没有可读项；眼睛点开仍是空的，用户的困惑没有解决。
- **每次切换都无条件读 keychain：** 舍弃。ASR/TTS 对非当前 provider 必然返回 `null`，还会在凭据库不可用时给用户制造一次无意义的错误提示。
- **切换后直接显示明文 Key：** 舍弃。Key 属于敏感信息，默认必须保持掩码，只在用户显式点眼睛时展开；回填本身不改变这一约束。
- **为 ASR/TTS 改成多厂商保存、每家的 Key 都保留：** 暂缓。当前产品模型是「一个语音 provider」，多厂商保留需要改设置存储、keychain 清理与切换语义；本次只统一已有能力下的表现。

## 后果与防回退

- 回填只写空输入框：用户手填的 Key 不会被异步返回的旧值覆盖；厂商已切走时结果丢弃。
- 切换厂商时 `revealed` 一律回到掩码态，回填的新 Key 不会以明文出现。
- 眼睛是否渲染只看「有已保存 Key 或输入框非空」；不要在空框上恢复一个永远点不开内容的按钮。
- ASR/TTS 不为非当前 provider 读取 Key；若未来支持多 provider 保存，再扩展读取规则并更新本 Note。

## 验证

- `FloatingBarApp.settings.test.tsx`：切到已保存厂商后 `API Key` 输入框回填 `deepseek-key` 且保持 `type="password"`；从云端切回本地时恢复 qwen 自己的 Key，确认 DeepSeek 手填的 Key 不会残留。
- `AsrSettingsGroup.test.tsx`、`TtsSettingsGroup.test.tsx`：切到未保存厂商清空 Key 且不显示眼睛；切回已保存 provider 后回填掩码 Key 并重新显示眼睛。
- `pnpm --filter @answra/ui test`（8 个相关文件 67 个用例先行通过；提交前跑 UI 全量）。
- 实机确认：模型 / ASR / TTS 三处切换厂商后输入框不再为空，眼睛可点开查看；未配置 Key 时没有眼睛按钮。
