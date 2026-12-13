# Note：模型 ID 支持从端点下拉候选，推理强度默认项去掉「厂商决定」

状态：已实施

## 问题

- 配置本地模型时只能手写模型 ID：用户要么去厂商文档里翻准确的 ID，要么先另外发一次请求确认端点到底提供哪些模型；填错只能等保存后调用失败才发现。
- 推理强度的默认项写成「默认（厂商决定）」（CLI 为「默认（厂商决定，不发送参数）」）：这句话既长又像在解释实现，用户只关心「不指定」。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/model/modelList.ts`：`/models` 响应的纯解析（去空、去重、排序），桌面与 CLI 共用；`contracts.ts` 增加 `ModelCatalogRequest` / `ModelCatalogView`。
  - `packages/shared/src/channels/model.ts`、`bridge.ts`：新增 `answra:model:list-models` 与 `listModelIds`。
  - `apps/desktop/src/main/model/modelCatalog.ts`：主进程的 `/models` 请求适配（地址校验、5s 超时、HTTP/坏响应错误）；`modelIpc.ts`、`modelRouter.ts` 接线。
  - `apps/desktop/src/preload`：两个入口都转发 `listModelIds`。
  - `packages/ui/src/components/controls/Listbox.tsx`、`menuPlacement.ts`：把列表表面与浮层定位从 `Select` 抽成共用原语。
  - `packages/ui/src/components/controls/ComboBox.tsx`：手写 + 候选的新组合框原语。
  - `packages/ui/src/components/panels/ChatProviderForm.tsx`：模型 ID 换成组合框，展开时才请求候选；推理强度默认项改为「默认」。
  - `apps/cli/src/tui/panels/EffortPicker.tsx`：默认项改为「默认（不发送参数）」。
- UI/进程/协议/持久化表面：新增只读 IPC；Key 只在渲染层内存与本次请求里出现，不写盘、不进日志。模型配置的保存语义、keychain account 与推理强度存储键都不变。
- 相关 Note：[统一推理强度](2026-12-08-unified-reasoning-level.md)。

## 影响表面

- 模型 ID 仍可手写；点字段右侧箭头才请求当前端点的 `/models`，候选最多 5 行、内部滚动、贴底向上展开。
- 读取使用表单里的当前 Key（切换厂商后已回填），请求失败或端点没有模型时在菜单内给出说明，不改输入框内容。
- 更换厂商或端点会清空旧候选与旧错误；异步返回时若端点已变，结果丢弃。
- 推理强度下拉的默认项在桌面显示「默认」、CLI 显示「默认（不发送参数）」，不再出现「厂商决定」。

## 决定

**模型 ID 采用「自由输入 + 按需候选」的组合框，而不是把该字段改成纯下拉。** 厂商目录故意不写死模型 ID（型号迭代快），自定义端点更无法预知；下拉只能是辅助。展开才发请求，避免每次打开设置都打一次 `/models`；请求失败保持手写可用。

**候选读取走主进程 IPC。** 渲染层不直接发跨域请求，超时与错误文案由主进程统一；Key 由渲染层随请求传入，主进程只用于 `Authorization` 头，不读取、不保存。

**列表表面抽成 `Listbox` 原语，由 `Select` 与 `ComboBox` 共用。** 否则 combo 会复制一份 listbox 结构与浮层定位，两份规则迟早分叉（字号继承、5 行上限、贴底向上都曾各自修过一次）。

**推理强度默认项只保留「默认」。** 「厂商决定」是对实现细节的解释，不是用户需要做的选择；CLI 保留「不发送参数」，因为它提示的是可观察行为。

## 曾考虑的替代方案

- **原生 `<datalist>`：** 舍弃。展开层由 OS 绘制，样式与产品自绘 listbox 分叉，和已废弃的原生 `<select>` 是同一类问题。
- **把模型 ID 改成 `Select` 纯下拉：** 舍弃。目录厂商与自定义端点都可能提供列表之外的模型 ID，纯下拉会锁死手写。
- **打开设置就预取候选：** 舍弃。会为每个用户产生一次无意义的网络请求；手写模型 ID 的用户完全不需要。
- **渲染层直接 `fetch` 端点：** 舍弃。跨域与超时不可控，错误也会绕过主进程的统一处理。
- **在渲染层把候选缓存到 localStorage：** 舍弃。候选随端点与 Key 变化，缓存过期后的错误列表比没有列表更误导。

## 后果与防回退

- 新增只读 IPC `answra:model:list-models`；不得让它写配置或保存 Key。
- `Listbox` 是唯一 listbox 结构；业务组件不得再复制菜单标记或浮层定位（守卫测试 `uiPrimitiveUsage` 锁住 `role="listbox"` 的唯一所有者）。
- 候选请求只在展开时发出；端点变化必须清空旧候选，异步结果要按端点身份丢弃。
- 手写模型 ID 永远可用：不得因为候选为空或读取失败禁用输入框。

## 验证

- `packages/shared/test/model/modelList.test.ts`：id 去空、去重、排序与坏形状返回 `undefined`。
- `apps/desktop/test/modelCatalog.test.ts`：鉴权头、无 Key 不带鉴权、HTTP 失败、坏响应、超时、地址校验。
- `packages/ui/test/controlsContract.test.tsx`：手写值保留、展开触发读取、选中候选写回输入框、空候选提示、方向键 + Enter 不离开输入框。
- `packages/ui/test/FloatingBarApp.settings.test.tsx`：点击「选择模型 ID」按当前端点与 Key 读取候选，选中后只改输入框不保存；随后仍可手写。
- `packages/ui/test/browser/selectMenuLayout.browser.test.tsx`：真实 Chromium 下 `Select` 的浮层行为在抽取 `Listbox` 后保持不变。
- `apps/cli/test/tui/panels/effortPanel.test.tsx`：默认项文案更新。
