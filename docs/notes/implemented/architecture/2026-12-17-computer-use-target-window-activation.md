# Note：桌面操控改为显式目标窗口绑定与自动激活

状态：已实施

> 已被取代：2026-12-17 起桌面操控改为纯屏幕坐标输入，`targetWindowId`、`expectedObservationId`、`focus`、自动激活与 `windowActivation.ts` 已全部移除；当前契约见 [桌面操控改为纯屏幕坐标输入并移除目标窗口模式](../simplification/2026-12-17-computer-use-generic-screen-input.md)。本文保留当时的目标窗口方案与取舍记录，不代表当前实现。

## 问题

此前的桌面操控契约把动作目标绑定到“当前前台窗口”：`ComputerAct` 必须传 `expectedWindowId`，且服务层要求它等于最新观察的 `activeWindow.id` 与注入瞬间的真实前台窗口；只要 Answra 自身窗口在前台就直接拒绝。

这在真实对话使用中形成死锁：

1. 用户在 Answra 对话框发消息，Answra 自身窗口几乎总在前台；
2. 观察出于安全隐藏自身窗口并返回 `activeWindow: none`，模型无法取得可操作的目标 id；
3. `ComputerAct` 无论点击任务栏还是操作后台窗口，都先因“前台是 Answra 自身窗口”被拒；
4. 模型用 `ComputerApp` 启动 Edge 期望切回已有窗口，结果新建了一个 Edge 窗口；
5. 已有 Edge 窗口里的目标标签页仍在后台，多应用非全屏层叠时无法安全切换，任务卡死。

根因不是模型找不到窗口，而是**把“选哪个窗口”与“当前谁在前台”绑成同一件事**。通用屏幕输入要作用于观察到的任一窗口，不能要求用户先手动切前台。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/schema/computer.ts`：动作目标字段由 `expectedWindowId` 改为 `targetWindowId`；新增 `focus` 命令（仅 `targetWindowId` + 可选 `expectedObservationId`）
  - `apps/agent/src/computer/tools/act.ts`、`descriptions.ts`、`format.ts`：工具 schema/说明/动作摘要改为目标窗口模式；`ComputerAct` 支持 `focus` 方法
  - `apps/desktop/src/main/computer/ports/computerPlatformAdapter.ts`：新增 `findWindow(nativeId)` 与 `activateWindow(window)` 原语
  - `apps/desktop/src/main/computer/platform/windows/nativeBridge.ts`、`windowQuery.ts`、`windowActivation.ts`、`windowsComputerAdapter.ts`：重新查询现存窗口身份；显式激活窗口（恢复最小化、`BringWindowToTop`、`SetForegroundWindow`、必要时 `AttachThreadInput` 回退）
  - `apps/desktop/src/main/computer/computerService.ts`：按 `targetWindowId` 解析目标、重新校验身份、自动激活目标后再注入；`focus` 仅激活并返回完成观察；序列开始激活一次，后续步骤只校验目标仍在前台，人工切走立即停止
  - 测试：`packages/shared/test/computerSchema.test.ts`、`apps/agent/test/computer/*.test.ts`、`apps/desktop/test/computer/computerService.test.ts`、`fakeComputerPlatformAdapter.ts`
- UI/进程/协议/持久化表面：
  - 不新增工具、UI、审批状态、worker 帧、IPC 或持久化字段；工具入口仍是 `computer.observe` / `computer.act` / `computer.app`
  - 观察结果 `activeWindow` 改为信息字段：可以为 `none`（Answra 自身或没有普通窗口在前台），不再作为动作目标来源
  - 坐标仍相对 `displayId` 的完整显示器归一化 0~1000；`observe.region` 仍只影响只读截图
- 相关 Note：
  - [可复用的桌面操控执行底座](../../proposed/architecture/2026-12-17-reusable-computer-use-foundation.md)
  - [桌面操控动作序列与观察绑定契约](2026-12-17-computer-use-sequence-and-observation-contract.md)
  - [桌面操控 Windows 平台层加固与生产接线](2026-12-17-computer-use-windows-hardening-and-production-wiring.md)
  - [桌面操控通用滚轮缩放与观察区域放大](2026-12-17-computer-use-scroll-modifiers-and-observation-region.md)
  - [桌面操控目标窗口观察、自身截图排除与重复截图收敛](2026-12-17-computer-use-targeted-observe-and-screenshot-efficiency.md)

## 决定

- **动作目标改为显式窗口 ID，不再从前台推断**：`ComputerAct` 的 `focus/move/click/scroll/type/key/sequence` 使用 `targetWindowId`，可来自 `ComputerObserve({listWindows:true})` 的 `windows` 列表或 `activeWindow`。即使目标窗口在后台、被其他非全屏应用遮挡，或当前前台是 Answra 自身，模型也可以指定它。
- **服务层负责激活目标窗口**：执行动作前，服务按不透明 id 从窗口登记表取出目标，用平台 `findWindow` 重新查询真实窗口并做完整身份校验（nativeId + processId + processCreationTime），再重新确认身份；如果目标不是前台，就显式调用 `activateWindow`（最小化先 `SW_RESTORE`，`BringWindowToTop` + `SetForegroundWindow`，必要时用 `AttachThreadInput` 回退），并校验激活后的实际前台仍是同一身份。激活失败直接 fail-closed，不注入。
- **前台只保留为注入瞬间的竞态保护**：Win32 `SendInput` 的键鼠仍由系统交给前台窗口，所以平台输入原语在注入前继续检查前台等于目标；但前台不再是“选目标”的前提。用户在动作执行瞬间抢焦点仍会中止，避免输入打错窗口。
- **新增 `focus` 方法用于“先切过去看一眼”**：当模型需要把已有窗口带到前台后查看完整截图再决定点击位置时，调用 `ComputerAct({method:"focus", targetWindowId})`；它只激活目标并返回完成观察，不注入其他输入。这样不必为了切换窗口去重新启动应用。
- **序列开始激活一次，之后不替用户反复抢焦点**：`sequence` 在第一步前激活目标并校验显示器；每一步只检查目标是否仍在同一显示器且仍是前台同一身份。若中途人工切走焦点，步骤立即停止并返回已完成进度，不自动重新激活。
- **动作观察绑定按目标集合校验**：观察记录保存 `displayId`、本次观察出现的窗口 id 集合（`windows` 与 `activeWindow`）与捕获时间；`expectedObservationId` 要求观察未过期、显示器一致且包含 `targetWindowId`，防止把旧观察套到未观察过的窗口。
- **自身窗口仍是硬边界**：观察列表继续排除 Answra 自身进程窗口；`targetWindowId` 解析到自身进程或身份不可确认时拒绝。`activeWindow: none` 的模型文本新增提示，说明动作按目标窗口生效、应从窗口列表选择目标，不能使用字面量 `"none"`。
- **工具引导避免无效兜底**：`ComputerObserve` 说明需用 `listWindows:true` 获取目标 id；`ComputerAct` 说明目标不需要先在前台、优先用 `focus` 切换已有窗口、避免依赖可能被其他应用截获的全局快捷键（如飞书会拦截 `Ctrl+Shift+A`）；`ComputerApp` 说明只用于启动程序，不用来切换已有窗口。
- 明确不做：本轮不实现基于 `PostMessage` 的后台键鼠消息注入，也不实现 UI Automation/Accessibility 后台控件操作。通用坐标键鼠在 `SendInput` 语义下仍需目标先到前台；真正不抢焦点的 Background 模式需要单独设计无障碍树与控件引用契约，不能用不稳定的窗口消息冒充。

## 模块边界

- `packages/shared/src/schema/computer.ts`：只定义跨进程命令 DTO、`targetWindowId` 与 `focus` 形状；不包含 Win32 激活细节或工具文案。
- `apps/agent/src/computer/`：只负责模型参数校验、描述、动作摘要与结果格式化；不判断窗口前台，也不调用平台 API。
- `apps/desktop/src/main/computer/ports/`：只扩展窗口查询与激活原语端口，不暴露原生句柄。
- `platform/windows/`：`findWindow`、真实窗口重新查询、`activateWindowsWindow` 与 Win32 前台回退留在适配层；`nativeBridge.ts` 仍是唯一 koffi 出口。
- `computerService.ts`：只做窗口登记表解析、身份与观察绑定校验、激活编排、序列前台竞态检查、坐标与捕获；不 import Electron/Win32。
- `inputInjection.ts`：继续在每次注入前校验目标身份与前台匹配，不参与目标选择。

## 曾考虑的替代方案

- **只增加 `focus` 命令，让模型先手动聚焦再按旧契约操作**：改动小，但仍要求每个动作前单独聚焦，且序列、观察绑定和 `activeWindow: none` 混乱仍在；舍弃，直接把动作目标统一为 `targetWindowId`，聚焦只是可选显式动作。
- **允许 Answra 自身前台时点击任务栏/后台窗口来切前台**：看似接近人工点击，但需要为坐标特判“允许点到自身以外”，安全规则复杂且依赖任务栏布局、通知区和 DPI；舍弃，用显式窗口身份激活更可验证。
- **用 `PostMessage`/`SendMessage` 向后台窗口发键鼠消息**：可以不动前台，但 Chromium/Electron/UWP/自绘控件对消息响应不一致，容易静默失败或卡住消息循环，还会遇到坐标/管理员权限问题；舍弃作为通用原语。
- **立刻实现 Windows UI Automation 后台操作**：适合控件级交互、但需要元素树、控件引用、读屏权限与跨框架适配，无法覆盖当前截图坐标点击类通用操作；作为后续独立的 Background 能力评估。
- **让 `ComputerApp` 检测已在运行的浏览器并改为激活已有窗口**：能修具体浏览器场景，但把应用语义塞进通用启动原语，其他多实例应用行为不一致；舍弃，由显式窗口目标解决切换。
- **动作继续要求调用方把 `expectedWindowId` 填成任意窗口但内部自动激活**：字段名仍暗示“预期前台”，旧调用方和模型容易误解；舍弃，重命名为 `targetWindowId` 并更新完整契约。

## 后果与防回退

- 从 Answra 对话框发起任务时，模型可以直接指定旧 Edge 窗口的 `targetWindowId`，服务会把该窗口激活后再输入；不需要用户先手动切前台，也不会为了切换窗口去新开浏览器。
- 这是共享 schema 的不兼容字段改名：仓库内所有工具、fake、worker 透传与测试已同步改为 `targetWindowId`；后续外部调用方必须迁移，不能再传 `expectedWindowId`。
- 序列中途人工切焦点仍会安全停止；只有命令开始时由服务激活一次目标，不会每一步强行抢回焦点。
- 激活依赖 Windows 前台规则：如果目标窗口被关闭、锁定、位于其他虚拟桌面或权限受限，激活会失败并返回结构化 `action-failed`，不会静默注入；最小化窗口从观察后被恢复的实机行为需验收。
- 通用坐标键鼠仍需目标在注入时处于前台（`SendInput` 限制）；后台无焦点控件操作尚未实现，不能把本变更宣传为 Background 模式。
- 模型观察截图仍是整块显示器合成图；目标窗口在前台后完成观察会显示它，被遮挡窗口的细节仍需先 `focus` 再观察或用后续窗口级捕获/无障碍能力解决。

## 验证

- `pnpm --filter @answra/shared exec vitest run test/computerSchema.test.ts`：6 通过（含 `targetWindowId` 必填、`focus` 命令合法/非法形状、观察结果校验）。
- `pnpm --filter @answra/agent exec vitest run test/computer`：15 通过（含 `focus` 映射与摘要、`targetWindowId` 校验、旧字段拒绝、工具描述引导）。
- `pnpm --filter @answra/desktop exec vitest run test/computer`：62 通过（含 Answra 自身/其他窗口前台时自动激活后台目标再点击、移动、序列激活一次、`focus` 仅激活不注入、激活失败 fail-closed、身份/显示器/观察绑定拒绝、序列中途焦点变化停止、窗口查询纯函数与 unsupported adapter）。
- `pnpm --filter @answra/shared typecheck`、`@answra/agent`、`@answra/desktop` typecheck 通过；`pnpm notes:check`、`pnpm roadmap:check`、`pnpm verify` 见最终门禁记录。
- 尚未在 Windows 11 实机验证：从 Answra 前台自动激活已有 Edge 窗口、最小化目标恢复、`SetForegroundWindow`/`AttachThreadInput` 在真实多应用/多显示器/DPI 环境的行为，以及目标关闭/锁屏/其他虚拟桌面时的失败路径；继续跟踪在 RM-0008 实机验收。
