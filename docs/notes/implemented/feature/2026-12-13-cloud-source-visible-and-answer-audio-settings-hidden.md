# Note：完整版显示云端订阅来源，答题版隐藏语音配置

状态：已实施

## 问题

- `full`（内部完整版）不包含 `local-model` 功能位，`ModelSettingsGroup` 在 `localAvailable=false` 时整块 `return null`。结果是完整版的设置页里连「云端订阅」这个来源都看不到，用户无法确认自己正在用云端模型。
- 反过来，`answer`（答题版）没有面试与语音链路（`interview` 被裁掉），设置页却仍然渲染「语音识别」和「语音合成」两组配置。这些配置在答题版里没有对应能力，属于无效入口。

## 涉及范围

- 代码/模块：
  - `packages/ui/src/components/panels/ModelSettingsGroup.tsx`：`localAvailable=false` 时改为渲染只读的「模型来源：云端订阅」行，不再整块消失；不展示模型列表或本地表单。
  - `packages/ui/src/components/panels/SettingsPanel.tsx`：ASR / TTS 设置分组由 `__ANSWRA_FEATURE_INTERVIEW__` 控制。
  - `apps/desktop/release-features.mjs`：`interview` 的禁止模块增加 `AsrSettingsGroup`、`TtsSettingsGroup`，打包审计会验证 answer 构建不包含这两块。
- UI/进程/协议/持久化表面：无新增 IPC、无存储变化；只是设置页在两种 Profile 下的可见内容不同。
- 相关 Note：[安装包功能裁切与发布 Profile](../architecture/2026-11-01-answer-only-release-profile.md)。

## 影响表面

- `full` 设置页「模型」分组显示「模型来源：云端订阅」，没有「本地模型」按钮，也没有模型 ID / Key 表单；云端模型仍由登录订阅下发，不列出可选模型。
- 开发态与 `answer` 保持原样：可以切换「本地模型 / 云端订阅」，本地分支是完整的厂商表单。
- `answer` 设置页不再出现「语音识别」「语音合成」；`full` 仍然显示，因为 `interview` 存在。
- 开启 `interview` 的 Profile 不受影响；关闭时这两块配置既不可见，也不会被打进 renderer 产物。

## 决定

**云端来源在禁用本地模型的 Profile 里保持可见，但只读。** `localAvailable` 表达的是「能不能配置自己的端点」，不是「有没有云端模型」；把整个分组藏掉会让用户误以为没有模型设置。只显示来源一行，不展示模型列表，符合「云端订阅就是目前这样」的既有行为。

**ASR / TTS 设置跟随 `interview` 功能位。** 语音链路目前只服务面试；用 `interview` 作为门禁可以让设置页与运行时能力保持一致，不必新增一个只控制设置显示的功能位。同时在打包审计里把这两个组件列为 `interview` 禁止模块，防止将来有人去掉门禁后仍能通过构建。

## 曾考虑的替代方案

- **给 `full` 加回 `local-model`：** 舍弃。完整版的产品定位是云端订阅；本次只要求「云端来源可见」，不需要恢复自定义端点。
- **用新的 `voice` 功能位控制 ASR/TTS：** 舍弃。当前语音能力与 `interview` 同生命周期，新增功能位会让每个 Profile 再写一遍决定，却没有独立语义。
- **只在 `answer` 里用 CSS 隐藏语音分组：** 舍弃。元素仍在 DOM 与 bundle 里，既会继续请求配置，也无法通过打包审计。
- **云端来源下展示服务端模型列表：** 舍弃。按用户确认，云端订阅保持现状，不展示有哪些模型。

## 后果与防回退

- `ModelSettingsGroup` 不得再以 `localAvailable` 为理由整块返回 `null`；禁用本地模型时必须保留「模型来源：云端订阅」。
- ASR / TTS 设置必须由 `interview` 功能位控制；删除门禁会让 `profiles:check` / `audit:packaged` 失败。
- `answer` 产物中不得出现 `AsrSettingsGroup` / `TtsSettingsGroup` 及其表单模块。

## 验证

- `packages/ui/test/FloatingBarApp.settings.test.tsx`：`localAvailable=false` 时显示「云端订阅」，不出现「本地模型」按钮与模型 ID 输入框。
- `pnpm --filter @answra/desktop dev:answer` 或 `build:answer` + `audit:packaged`：answer 不包含语音设置模块，full 仍包含。
- `pnpm verify`、`pnpm notes:check` 通过。

## 后续变更（2026-12-14）

`full` 已加入 `local-model` 功能位，两个 Profile 都开放自定义厂商。本文第 34 行「给 `full` 加回 `local-model`：舍弃」的决定被 [答题包与完整版都开放本地模型](2026-12-14-local-model-open-in-both-profiles.md) 取代；`localAvailable=false` 时保留「模型来源：云端订阅」的约束仍然有效，`localAvailable=true` 时输出仍是「本地模型 / 云端订阅」二选一。
