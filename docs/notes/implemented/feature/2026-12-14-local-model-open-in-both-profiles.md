# Note：答题版与完整版都开放本地模型

状态：已实施

## 问题

安装 `v0.1.2` 完整版（`Answra Internal`）后，设置页「模型」只剩一行只读的「模型来源：云端订阅」，自定义厂商表单完全不可见，用户以为本地模型配置被删除。

根因不是这次删了代码，而是发布 Profile 与 UI 门禁对不上：

- `local-model` 功能位在 `answer` 里包含、在 `full` 里排除（2026-11-17 的决定：完整版定位云端订阅，避免绕过订阅门禁）。
- 2026-12-13 起 `ModelSettingsGroup` 改为按 `localAvailable` 渲染，`localAvailable=false` 时只显示云端来源行。
- 结果：完整版按设计只剩云端订阅；用户日常使用完整版（要面试/语音），拿不到自定义 provider。

## 涉及范围

- 代码/模块：
  - `apps/desktop/release-profiles.json`：`full.include` 加入 `local-model`，`full.exclude` 置空。
  - `apps/desktop/test/releaseProfile.test.ts`：断言两个 Profile 都含 `local-model`。
- UI/进程/协议/持久化表面：无新增 IPC、无存储变化；`isLocalModelAvailable(isPackaged, features)` 与设置页渲染逻辑不变，只是 `full` 的清单现在含该功能位。
- 相关 Note：
  - [答题安装包支持本地模型](2026-11-17-answer-package-local-model.md)
  - [完整版显示云端订阅来源，答题版隐藏语音配置](2026-12-13-cloud-source-visible-and-answer-audio-settings-hidden.md)
  - [安装包功能裁切与发布 Profile](../architecture/2026-11-01-answer-only-release-profile.md)

## 影响表面

- 完整版设置页「模型」恢复「本地模型 / 云端订阅」二选一：本地分支可选厂商预设或自定义端点，填模型 ID 与 API Key；云端分支保持原样，不列出具体模型。
- 答题版行为不变（本来就含 `local-model`）。
- 开发态行为不变（始终开放）。
- 云端订阅的登录、令牌与端点在两个包中都不变；本地模型仍走 `auth: "local"`，不触发云端令牌刷新。

## 决定

**两个 Profile 都包含 `local-model`。** 产品上不再用安装包类型区分「能不能自带模型」：答题版与完整版都允许用户配置 OpenAI 兼容端点，云端订阅作为并列来源保留。订阅门禁只留在服务端权益与云端端点，不再依赖安装包删功能。

**门禁实现保持不变。** 仍然只由发布清单的 `local-model` 功能位驱动 `localAvailable`；运行时按 `features.includes("local-model")` 判定，不读 `package.json`、不猜 Profile。区别只是 `full` 的清单现在包含它。

## 曾考虑的替代方案

- **保持 `full` 排除、让用户改装答题版：** 舍弃。完整版是日常使用（面试/语音）的包，要求用户在两个安装包之间切换配置模型不可接受。
- **在 UI 里按 Profile 名字分支显示：** 舍弃。发布策略会渗进 renderer，且与 `localAvailable` 现有的单一判定源冲突。
- **给 `full` 新增独立功能位（如 `full-local-model`）：** 舍弃。语义与 `local-model` 完全相同，会让每个 Profile 多写一遍决定，并在审计里多一条无意义约束。
- **把订阅门禁挪到本地模型调用路径：** 舍弃。本地模型本来就不经过云端令牌，加门禁会破坏「自带 Key 直接可用」的能力。

## 后果与防回退

- `full` 不得再以「内部版只走云端」为理由排除 `local-model`；`profiles:check` 与 `releaseProfile.test.ts` 会拦住改回排除的提交。
- `localAvailable=false` 的降级渲染（只读「模型来源：云端订阅」）必须保留，用于将来确实要禁用本地模型的 Profile。
- 本地模型的 Key 仍只从 OS keychain 读取，不得为了「方便」回退到共享 `config.json` 明文。
- 云端订阅不因本次变更展示模型列表；如需展示，另立决策。

## 验证

- `apps/desktop/test/releaseProfile.test.ts`：`answer` 与 `full` 的 manifest 都含 `local-model`，`full` 仍含 `interview`。
- `pnpm --filter @answra/desktop profiles:check` 通过（10 项功能在每个 Profile 都有明确决定）。
- 实机：安装新的完整版，设置页应出现「本地模型 / 云端订阅」二选一，保存厂商配置后可发消息；云端订阅登录路径不变。
