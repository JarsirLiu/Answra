# Note：桌面模型设置移除已保存列表与状态文字

状态：已实施

> 后续：2026-12-13 起桌面通过供应商下拉直接激活 `model.saved` 中的配置，模型 ID 与 Key 不再重填，入口仍不是表单下方的列表；见 [桌面设置页从供应商下拉切回已保存配置](../feature/2026-12-13-desktop-saved-provider-activation.md)。下文「桌面不再能切换历史配置」「桌面只是不再读它」已被该入口取代。

## 问题

桌面「设置 → 模型」在厂商表单下方展示「已保存」列表，并在保存按钮左侧显示「已保存 / 已配置 / 尚未配置」状态文字。用户保存 NVIDIA 模型后，仍会看到绿色的「已保存」提示和一条历史配置「自定义 · gpt-6.1-terra」。

这条历史配置来自 `config.json` 的 `model.saved`：`activateLocalModel` 在切换厂商时把旧配置保留下来，桌面设置页把整份列表读出来渲染。用户认为它和当前表单无关，明确要求设置页只保留上方配置框，不再出现列表或任何状态文字。

## 涉及范围

- 代码/模块：
  - `packages/ui/src/components/panels/ModelSettingsGroup.tsx`：移除已保存列表、切换处理与 `notice` 状态。
  - `packages/ui/src/components/panels/ChatProviderForm.tsx`：移除保存结果状态行。
  - `packages/ui/src/components/panels/SettingsPanel.css`：移除已保存列表样式，保存行改为右对齐。
  - `packages/shared/src/model/contracts.ts`：`ModelSettingsView` 移除 `saved`。
  - `packages/shared/src/channels/model.ts`、`packages/shared/src/bridge.ts`：移除 `activate-saved` 频道与 `activateModelSaved` bridge。
  - `apps/desktop/src/main/{conversation/modelSettings,conversation/modelRouter,model/modelIpc}.ts`、`apps/desktop/src/preload/{index,answer}.ts`：移除激活已保存配置的实现与 IPC。
- 持久化表面：`config.json` 的 `model.saved` 保持不变；CLI `/provider` 与远程 `model-saved` 能力继续读写它。
- 相关 Note：
  - [多厂商模型配置的保存与切换](../../proposed/architecture/2026-12-01-model-config-presets.md)
  - [CLI `/provider` 厂商切换面板](../feature/2026-12-03-cli-provider-switch-panel.md)

## 决定

- 桌面设置页只保留厂商表单（供应商、端点、模型、推理、Key）与保存/清除按钮，不再展示已保存列表或保存状态文字。
- 对话模型的保存行没有左侧状态文字，动作需要靠右；但 `.setting-model-footer` 同时被远程控制与 TTS/ASR 使用（状态在左、动作在右）。因此不改共用规则，只给 `.setting-model-actions` 加 `margin-left: auto`：有状态文字时状态留在左侧，没有状态文字时动作自然靠右。
- 桌面不再提供「切换已保存配置」入口；`ModelSettingsView` 不再携带 `saved`，`answra:model:activate-saved` 频道与 `activateModelSaved` bridge 一并删除，不留死接口。
- `config.json` 的 `model.saved` 继续由 `activateLocalModel` 维护，因为 CLI `/provider` 与远程 host 的厂商切换依赖同一份数据；桌面只是不再读它。
- Key 读取失败仍以错误行提示（「无法读取系统中的 API Key」），错误不是状态装饰，保留。

## 移除内容

- 设置页「已保存」列表、`activateSaved` 前端处理与 `providerLabel` 工具函数。
- 保存按钮左侧的「已保存 / 已配置 / 尚未配置」文字；保存成功后不再显示任何状态词。
- `ModelSettingsView.saved`、`ModelChannels.ActivateSaved`、`DesktopBridge.activateModelSaved`、`ModelSettingsStore.activateSaved` 与 `ModelRouter.activateSaved`。
- `.setting-saved-list` / `.setting-saved-option` 样式。

## 重新引入条件

- 只有桌面端需要「配置切换」这一独立产品能力时，才重新引入列表与激活频道；引入时必须重新设计入口，不能把历史 `model.saved` 直接铺在表单下方。
- 重新引入需要同时补 `ModelSettingsView` 字段、IPC、bridge、preload、主进程存储方法与 UI 测试，并说明与 CLI `/provider` 的身份规则保持一致。

## 曾考虑的替代方案

- **只隐藏列表、保留状态文字：** 舍弃。用户明确要求下方不出现任何文字提示；状态词仍然是每次保存后出现的噪音。
- **把 `model.saved` 从 `config.json` 删除：** 舍弃。CLI `/provider` 与远程厂商切换依赖这份数据，删除会破坏另一个已交付的能力；桌面不展示不等于存储要消失。
- **保留 `activate-saved` IPC 供将来使用：** 舍弃。没有 UI 调用方的频道和 bridge 是死代码，后续重新引入应按新契约重写。
- **把列表改成默认折叠：** 舍弃。用户要求设置页只保留表单，折叠入口仍然占据视觉位置。

## 后果与防回退

- 设置页在保存 NVIDIA（或任何厂商）后只更新表单，不再出现「已保存」或历史条目。
- 桌面不再能切换历史配置；要换厂商直接在供应商下拉里选并保存。CLI 与远程的切换入口不受影响。
- 历史 `model.saved` 条目仍留在配置文件里，但桌面不可见；这是保留 CLI 能力的代价。
- 防回退测试：
  - `FloatingBarApp.settings.test.tsx` 在模型分组内断言「已保存 / 已配置 / 尚未配置」均不存在（TTS/ASR 分组的状态文字不参与）；
  - `modelRouter.test.ts` 的 `toView` 只接收设置与 `localAvailable`；
  - `modelSettings.test.ts` 不再有 `activateSaved` 用例，自定义端点仍只保留一条。

## 验证

- `pnpm --filter @answra/ui typecheck`
- `pnpm --filter @answra/shared typecheck`
- `pnpm --filter @answra/desktop typecheck`
- `pnpm --filter @answra/ui exec vitest run test/FloatingBarApp.settings.test.tsx`
- `pnpm --filter @answra/desktop exec vitest run test/modelRouter.test.ts test/modelSettings.test.ts test/conversationIpc.test.ts`
