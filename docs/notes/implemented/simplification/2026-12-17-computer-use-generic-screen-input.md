# Note：桌面操控改为纯屏幕坐标输入并移除目标窗口模式

状态：已实施

## 问题

此前的桌面操控经过多轮演进，最终把动作目标绑定到显式 `targetWindowId` 并自动激活窗口，同时保留 `focus` 方法、`expectedObservationId` 观察绑定、逐步前台校验，以及键盘注入对 Answra 自身窗口和长文本焦点变化的拒绝。这些窗口级约束与真实用户操作不一致：

1. 用户明确要求“想点击屏幕哪里，就是哪里”：AI 应像人一样看整屏截图，直接点击看得见的位置（任务栏、托盘、桌面、叠放窗口、对话框）；显式目标窗口和自动激活反而阻止或扭曲点击任务栏图标、托盘、桌面图标等屏幕坐标操作。
2. 窗口激活会额外改变前台、抢用户焦点，并在窗口被遮挡/最小化/多应用层叠时引入不可预测的激活失败；模型容易为了拿到或激活窗口 id 绕去 Shell/UI Automation。
3. 键盘守卫拒绝 Answra 自身窗口在前台时的输入，并在长文本逐字符输入期间因前台窗口身份变化或无法确认而中止；这仍然是按窗口身份限制输入，而不是“发给当前系统键盘焦点”的真实行为。
4. 观察登记表 TTL、`expectedObservationId` 与逐步前台复检把动作新鲜度绑定到目标窗口；通用屏幕操作只需要显示器与坐标，窗口列表与 `activeWindow` 只是只读信息。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/schema/computer.ts`：移除 `targetWindowId`、`expectedObservationId` 与 `focus` 动作；所有输入命令和 `sequence` 只携带 `displayId`；观察 `observationId` 与 `frameFingerprint` 保留为信息与变化/稳定判定字段。
  - `apps/desktop/src/main/computer/computerService.ts`：移除目标解析、窗口身份校验、自动激活、观察登记表/TTL 与前景检查；`observe` 只读，`act`/`sequence` 只解析显示器并按屏幕坐标注入；`sequence` 严格串行、首次失败即停并返回进度。
  - `apps/desktop/src/main/computer/ports/computerPlatformAdapter.ts`：移除 `findWindow`、`activateWindow` 与输入原语的目标窗口参数；说明鼠标/滚轮按坐标注入、键盘发给当前系统焦点。
  - `apps/desktop/src/main/computer/platform/windows/inputInjection.ts`：鼠标移动/点击/滚轮直接注入屏幕坐标；键盘直接走 SendInput，不再查询或拦截前台窗口、不再在中途校验前景身份；保留逐字符节流、取消与输入释放。
  - `apps/desktop/src/main/computer/platform/windows/windowsComputerAdapter.ts`、`unsupportedAdapter.ts`、`windowQuery.ts`、`nativeBridge.ts`：删除窗口激活实现与相关原生绑定；窗口枚举仍用于只读信息（含最小化窗口恢复位置）。
  - `apps/agent/src/computer/tools/act.ts`、`observe.ts`、`format.ts`、`descriptions.ts`：移除目标窗口 schema/摘要；工具说明改为直接屏幕坐标操作，明确 `type`/`key` 发给当前键盘焦点、需先点击目标控件。
  - 测试：`packages/shared/test/computerSchema.test.ts`、`apps/agent/test/computer/*.test.ts`、`apps/desktop/test/computer/*.test.ts`、`apps/desktop/test/computer/fakeComputerPlatformAdapter.ts`。
- UI/进程/协议/持久化表面：
  - 不新增工具、Bot、UI 审批门禁、worker 帧、IPC 或持久化字段；仍是单一 `conversation.general` Bot 与 `computer.observe` / `computer.act` / `computer.app` 三个工具。
  - 观察仍是完整显示器截图 + 显示器/活动窗口/可选窗口列表/时间信息；自身窗口在截图时临时开启捕获保护隐藏，等待 60ms 生效。
  - 保留完整屏幕帧本 Turn 粘性保留、区域截图临时放大、`scroll.modifiers`（如 Ctrl+滚轮缩放）、`observe.region`、`sequence` 与完成截图机制。
- 相关 Note：
  - [桌面操控改为显式目标窗口绑定与自动激活](../architecture/2026-12-17-computer-use-target-window-activation.md)（已被本 Note 取代）
  - [桌面操控目标窗口观察、自身截图排除与重复截图收敛](../architecture/2026-12-17-computer-use-targeted-observe-and-screenshot-efficiency.md)
  - [桌面操控动作序列与观察绑定契约](../architecture/2026-12-17-computer-use-sequence-and-observation-contract.md)
  - [桌面操控完整屏幕帧跨 Step 保留与区域截图共存](../architecture/2026-12-17-computer-use-retained-full-screen-frame.md)
  - [窗口观察列表包含最小化窗口，避免桌面操控退化到 Shell/UI Automation](../bug-fix/2026-12-17-computer-use-minimized-windows-in-window-list.md)
  - [可复用的桌面操控执行底座](../../proposed/architecture/2026-12-17-reusable-computer-use-foundation.md)

## 决定

- **动作只绑定显示器与屏幕坐标**：`displayId` 是动作唯一的目标绑定；移除 `targetWindowId`、`expectedObservationId` 与 `focus`。`move`/`click`/`scroll` 使用相对该显示器 `bounds` 的归一化 0~1000 坐标，直接映射成虚拟桌面物理像素并注入，不选择、不激活、不校验任何窗口，也不要求窗口在前台。
- **键盘像真实用户一样发给当前键盘焦点**：`type`/`key` 不再查询或拦截前台窗口；不拒绝 Answra 自身窗口在前台，也不再因长文本中途前景窗口身份变化或无法确认而中止。模型若想输入到某应用，应先点击可见的输入框或窗口使其获得键盘焦点，再发键盘动作；这属于使用方式引导，不是平台拦截。保留取消检查、逐字符节流、按键白名单与异常/取消/dispose 时释放已按下输入。
- **`observe` 保持只读**：观察总是返回当前显示器完整截图与 `activeWindow` 信息，可选 `listWindows:true` 返回只读窗口列表（含最小化窗口与其恢复位置），不激活或切换任何窗口；窗口 id 只用于读取信息，不能作为动作参数。Answra 自身进程窗口继续从截图（临时捕获保护）、`activeWindow` 与窗口列表排除。
- **`sequence` 只是同显示器短链**：步骤共享 `displayId`，严格按顺序在单个队列槽位执行，步骤间不做窗口/前台复检，首次失败或取消即停并报告 `completedSteps`/`failedStepIndex`/时序；成功只做一次最终稳定等待与完成截图。
- **保留已有屏幕观察效率与安全边界**：完整桌面帧在本 Turn 内粘性保留、区域截图不替换整屏、`stable:false` 不暗示重拍；输入仍有坐标/文本/按键/滚轮/序列上限，失败/取消/dispose 统一释放；截图与自身窗口保护逻辑不变。不引入持续推屏、视频流、后台无焦点控件操作或新的 Bot/模式。
- **工具引导改为通用屏幕操作**：说明直接点击屏幕坐标下的可见内容（窗口控件、标签页、对话框、任务栏、托盘、桌面）；切换被遮挡/最小化应用用任务栏/托盘图标或可见切换器/Alt+Tab，不为已打开页面另开窗口或启动应用；桌面 UI 任务不用 Shell/PowerShell/UI Automation 绕路；优先用 `sequence` 打包可预测短链。

## 移除内容

- 共享 schema 的 `targetWindowId`、`expectedObservationId` 字段与 `focus` 命令方法（旧形状现在返回 `invalid-command` / `invalid-input`）。
- `computerService` 的窗口目标解析/身份校验、`activateWindow`/`ensureTargetForeground` 激活编排、观察登记表与 TTL（`observationTtlMs`）、序列逐步前台校验与观察绑定校验。
- 平台端口与 Windows 适配层的 `findWindow`、`activateWindow`、`windowActivation.ts`、相关原生激活绑定与 `sameWindowIdentity` 比较函数。
- Windows 键盘注入的 `assertKeyboardForeground` / `assertStableKeyboardForeground` 守卫（拒绝 Answra 自身窗口、拒绝空前台、长文本中途中止）。
- 工具描述中“从窗口列表选目标 / 目标不需要先在前台 / 优先 focus / 键盘拒绝自身前台”等目标窗口模式文案。

## 重新引入条件

- 只有产品再次明确要求“按窗口定向/后台操作”或需要不改变可见屏幕的控件级操作时才考虑重新引入；届时应作为独立能力重新设计契约（例如窗口定向输入或 UI Automation/WGC 后台捕获），不得在通用 `computer.act` 上静默恢复 `targetWindowId` 字段、自动激活或按窗口身份拒绝输入。
- 重新引入必须单独记录 Note、共享 schema 字段、平台原语、安全边界、测试与实机验收证据，并明确如何与纯屏幕坐标操作共存而不破坏“想点哪里就是哪里”的通用语义。

## 曾考虑的替代方案

- **保留 `targetWindowId` 并由服务自动激活目标窗口（上一版方案）**：能处理后台窗口和部分被遮挡场景，但无法自然表达点击任务栏/托盘/桌面等屏幕位置，自动激活会抢焦点并在多应用层叠时失败；与“像人一样操作整屏”的产品方向冲突，舍弃。
- **只对点击任务栏/桌面做特判，其他动作仍绑定窗口**：规则复杂、依赖任务栏布局与 DPI，而且键盘输入仍需按窗口校验，模型要理解两套语义；舍弃，统一为纯屏幕坐标与当前系统键盘焦点。
- **保留键盘守卫（拒绝 Answra 自身前台、长文本焦点变化中止）**：看似更安全，但不是真实用户行为，容易把合法操作中断为“焦点窗口已变化”错误；同时观察已隐藏自身窗口，模型按引导先点击目标控件即可，舍弃窗口级键盘限制，只保留输入释放、白名单和取消。
- **用 PostMessage/UI Automation 在后台按控件操作**：可避免前台限制，但 Chromium/Electron/UWP/自绘控件兼容性不一致，需要元素树、权限与控件引用契约，属于另一条独立能力路线；本轮不引入，继续保持通用键盘鼠标 + 截图语义。
- **默认持续推屏/实时视频替代工具截图**：违背“工具是截图唯一来源、不自带首图”的既有决定，成本和复杂度高；舍弃，继续用工具驱动的完整帧 + 区域裁剪。

## 后果与防回退

- 模型看到整屏后可以直接点击任务栏、托盘、桌面、可见窗口和对话框，不需要窗口 id 或 `focus`；被遮挡/最小化应用通过可见切换入口操作，不再因为“窗口不在前台”被拒绝或自动激活。
- 键盘输入完全由操作系统当前焦点决定：模型必须像人一样先点击目标窗口/输入框；如果焦点不在预期控件，文本会进入当前焦点所在位置。引导和完成截图用于让模型确认与纠正，平台不再用窗口身份拦截。
- 自身窗口仍从截图与观察列表隐藏，但真实输入不做窗口特判：若自身窗口实际覆盖在点击坐标之上，真实鼠标事件仍会命中它；模型应通过任务栏/托盘切到目标应用并依赖完成截图确认。
- 共享 schema 不兼容变更：仓库内工具、fake、worker 透传、测试与工具描述已同步；外部或旧调用传 `targetWindowId`/`expectedObservationId`/`focus` 会被严格 schema 拒绝，不能静默忽略。
- 防回退约束：`computerService` 不再持有窗口目标/观察 TTL；输入原语只接收显示器坐标与当前键盘焦点；`descriptions.ts` 不得再出现 `targetWindowId`/`focus` 或“按窗口拒绝键盘”文案；新增测试固定 Answra 自身或任意窗口在前台时鼠标仍按坐标注入、序列不因前台变化停止、旧字段被拒绝。
- 仍待 Windows 11 实机验收：任务栏/托盘/桌面点击、最小化/被遮挡窗口切换、自身窗口排除与 60ms 生效等待、键盘焦点与长文本输入、多显示器/DPI、Ctrl+滚轮缩放与区域观察。

## 验证

- `pnpm --filter @answra/shared exec vitest run test/computerSchema.test.ts`：6 通过（含仅 `displayId` 绑定、旧字段与 `focus` 拒绝）。
- `pnpm --filter @answra/agent exec vitest run test/computer`：16 通过（含通用屏幕坐标/键盘焦点描述、旧字段拒绝、序列与格式化）。
- `pnpm --filter @answra/desktop exec vitest run test/computer`：60 通过（含无视前台窗口坐标注入、Answra 自身前台点击、序列前台变化继续、旧字段拒绝、窗口列表只读与最小化窗口、滚轮/区域/捕获与释放）。
- `pnpm --filter @answra/shared typecheck`、`@answra/agent`、`@answra/desktop` typecheck 通过。
- 全量 `pnpm verify` 通过：biome 1689 文件、所有工作区包 typecheck、`db:check`、全部 vitest（shared 163、agent 1329、desktop 677/1 skipped、ui 679、cli 727 等）、发布 Profile 规范化检查、架构检查与设计令牌检查通过；`pnpm notes:check`、`pnpm roadmap:check` 通过（RM-0008 无 trailer 提交提示为预期）。Windows 11 实机验收仍跟踪在 RM-0008；2026-12-17 18:52 真实会话暴露的是任务栏小图标视觉定位误点，已由[区域观察文案与小图标引导修复](../bug-fix/2026-12-17-computer-use-region-crop-label-and-icon-grounding.md)跟进。
