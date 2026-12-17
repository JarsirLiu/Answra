# Note：窗口观察列表包含最小化窗口，避免桌面操控退化到 Shell/UI Automation

状态：已实施

> 后续：2026-12-17 通用屏幕坐标输入改造已移除 `targetWindowId`、`focus` 与自动激活；最小化窗口仍保留在只读窗口列表中并用 `GetWindowPlacement` 恢复位置展示，但只用于信息参考，切换最小化/被遮挡应用改为点击可见任务栏/托盘图标或使用可见切换器；禁止用 Shell/UI Automation 枚举桌面 UI 的引导仍保留。当前契约见 [桌面操控改为纯屏幕坐标输入并移除目标窗口模式](../simplification/2026-12-17-computer-use-generic-screen-input.md)。

## 问题

真实会话（2026-12-17 17:29 `active-chat-conversation`，用户要求“使用 computer use，在 Edge 里找到已打开的阜宁设备哨兵系统标签页”）中，模型没有正常用屏幕截图和键鼠操作，而是连续执行 `RunCommand`/PowerShell `UIAutomationClient`，最后被用户取消：

1. `17:29:14` `ComputerObserve({listWindows:true})` 返回整屏截图和 25 个窗口，但没有 `msedge.exe`/Edge 窗口；`activeWindow: none`。
2. 模型判断无法从列表取得 Edge 的 `targetWindowId`，于是用 `Get-Process msedge` 拿到 Edge 主窗口句柄 `328514` 与 PID `16840`。
3. 随后连续三次用 `RunCommand` 执行 PowerShell + `System.Windows.Automation`：从固定句柄读取 Edge 根元素、枚举 `TabItem` 与按钮、遍历全部 1813 个 UIA 元素，只找到 2 个侧边栏 `TabItem`（“快速”“千问Go!”）和“搜索标签页”按钮；始终没有操作屏幕。
4. `17:30:18` 用户取消；整轮 6 步、68.9 秒、6 次工具调用，其中 3 次是 Shell。

根因不是模型不接受截图，而是**窗口枚举排除了最小化窗口**：

- `EnumerateWindows`/`enumerateVisibleWindows()` 对 `IsIconic(handle) === true` 的窗口直接跳过，`shouldIncludeWindow()` 也要求 `!facts.isMinimized`。
- 当时 Edge 窗口确实是**最小化**状态：`IsWindowVisible=true`、`IsIconic=true`，`GetWindowRect` 为标准最小化位置 `-24576,-24576,159x27`。`Get-Process` 的 `MainWindowHandle` 仍能拿到它的句柄，所以模型转向 Shell/UIA。
- `computerService` 的目标解析与 `activateWindowsWindow()` 本来已支持按 `targetWindowId` 自动 `SW_RESTORE` 恢复最小化窗口；只是最小化窗口从未进入观察列表，模型拿不到那个 id。
- 同时，工具描述没有明确禁止在桌面任务中用 Shell/PowerShell/UI Automation 代替 `ComputerObserve`/`ComputerAct` 去枚举窗口或控件，模型因此沿 UIA 路线越走越远。

## 根因

- Windows 窗口枚举层把 `IsIconic(handle)` 为真的最小化窗口直接排除：`enumerateVisibleWindows()` 对最小化窗口不读取 bounds/title，`shouldIncludeWindow()` 又要求 `!isMinimized`。服务层的 `targetWindowId` 激活与 `SW_RESTORE` 恢复路径本来可用，但最小化窗口从未进入观察 DTO，模型拿不到 id。
- 最小化窗口的 `GetWindowRect` 是屏幕外的 `-24576,-24576` 小矩形，不能直接作为展示边界；需要读取 Win32 `GetWindowPlacement` 的恢复位置。
- 工具描述只说用 `ComputerObserve(listWindows:true)` 选目标，没有明确禁止用 Shell/UIA 枚举桌面 UI，于是模型在目标缺失时用 `Get-Process` 拿到主窗口句柄后转向 PowerShell 遍历 UIA 树。

## 涉及范围

- 代码/模块：
  - `apps/desktop/src/main/computer/platform/windows/nativeBridge.ts`：新增 Win32 `GetWindowPlacement` 绑定与 44 字节 `NativeWindowPlacement` 扁平结构，仍是唯一 koffi 出口
  - `apps/desktop/src/main/computer/platform/windows/windowQuery.ts`：`shouldIncludeWindow` 不再因最小化拒绝；`enumerateVisibleWindows` 对最小化窗口用 `GetWindowPlacement().rcNormalPosition` 作为展示/恢复边界并继续读取标题、DWM cloaked 与工具窗标记；恢复位置不可读时才回退 `GetWindowRect`
  - `apps/agent/src/computer/tools/descriptions.ts`：`ComputerObserve` 与 `ComputerAct` 说明窗口列表包含最小化窗口、选中后自动恢复激活；明确桌面 UI 任务不要用 Shell/PowerShell/UI Automation 枚举窗口、标签页或控件，窗口缺失时重新观察一次并按标题/进程名选择，仍缺失则告知用户
  - 测试：`apps/desktop/test/computer/windowsPure.test.ts`
- UI/进程/协议/持久化表面：
  - 不新增共享 schema 字段、工具、UI、IPC、worker 帧或持久化；观察到的最小化窗口仍以现有 `ComputerWindow` DTO（id/title/processName/bounds/isForeground）返回
  - 最小化窗口的 `bounds` 是恢复后的正常位置，不是屏幕外最小化坐标；真实激活后仍以 `findWindow` 重新查询的窗口身份和前台几何为准
- 相关 Note：
  - [桌面操控改为显式目标窗口绑定与自动激活](../architecture/2026-12-17-computer-use-target-window-activation.md)
  - [桌面操控目标窗口观察、自身截图排除与重复截图收敛](../architecture/2026-12-17-computer-use-targeted-observe-and-screenshot-efficiency.md)
  - [可复用的桌面操控执行底座](../../proposed/architecture/2026-12-17-reusable-computer-use-foundation.md)

## 决定

- **最小化窗口纳入观察窗口列表**：`shouldIncludeWindow` 只要求窗口可见、非 DWM cloaked、非工具窗、有面积，并且是前台窗口或有非空标题；最小化不再作为排除条件。这样模型始终能拿到 Edge 等最小化应用的 `targetWindowId`，再用 `focus` 或直接动作让服务恢复并激活它。
- **最小化窗口展示恢复边界而不是 `-24576` 屏幕外矩形**：通过 `GetWindowPlacement` 读取 `rcNormalPosition`，让列表里的 bounds 与显示器选择保持合理；服务在注入前仍会重新查询真实窗口，激活后以实际前台窗口校验显示器与身份，不信任旧几何。
- **明确禁止 Shell/UIA 绕路**：工具描述补充“桌面 UI 任务使用 computer 工具，不要用 Shell/PowerShell/UI Automation 脚本枚举窗口、标签页或控件；窗口不在列表时重新观察一次并按标题/进程名选择，仍不存在则告知用户”。通用 Shell 工具本身仍保留给文件/命令行任务，不在运行时硬禁。
- 明确不做：不引入 Windows UI Automation 后台操控、不新增 Windows 专属窗口过滤白名单、不改动目标解析/激活/序列前台竞态校验与截图保留策略。

## 修复

- `windowQuery.ts` 的窗口过滤不再因最小化拒绝，`enumerateVisibleWindows()` 对可见顶层窗口统一读取标题、cloaked/工具窗标记与进程身份；最小化窗口改用 `GetWindowPlacement().rcNormalPosition` 作为展示/恢复边界，失败时回退 `GetWindowRect`。
- `nativeBridge.ts` 新增只读的 `GetWindowPlacement` 绑定与 44 字节结构定义，继续作为唯一 koffi 出口。
- `descriptions.ts` 补充“窗口列表包含最小化窗口、选中后自动恢复激活”和“不要用 Shell/PowerShell/UI Automation 枚举桌面窗口、标签页或控件”的显式引导。
- `windowsPure.test.ts` 把“最小化候选窗口保留”固定为回归用例。

## 模块边界

- `nativeBridge.ts`：只增加一个只读 Win32 结构与函数绑定；不暴露句柄给上层。
- `windowQuery.ts`：只决定候选窗口过滤与展示几何；激活、恢复与身份校验仍由 `windowActivation.ts` 与 `computerService.ts` 负责。
- `descriptions.ts`：只做模型可见行为引导，不改变工具 schema 或执行语义。
- `computerService.ts`：无需改动；已有 `findWindow`/`activateWindow`/`ensureTargetForeground` 已支持最小化恢复。

## 曾考虑的替代方案

- **只修改提示词，让模型用 `ComputerApp` 重启/激活 Edge**：会新开窗口或标签，违反“不要为已打开的页面另开浏览器/窗口”的约束，且无法解决拿不到已有窗口 id 的根本问题；舍弃。
- **在服务层对最小化窗口返回伪造的固定 bounds 或屏幕外坐标**：实现简单，但模型会看到 `x=-24576` 或错误显示器几何；改用 `GetWindowPlacement` 读取真实恢复位置，失败时才回退。
- **让 `ComputerObserve` 默认自动恢复/激活所有最小化窗口**：观察应是只读的，不应改变用户桌面状态；保留显式 `targetWindowId` 激活语义。
- **直接禁用 `RunCommand` 或检测 PowerShell 中的 UIAutomation 并拒绝**：会误伤正常命令行/脚本任务，也把产品策略塞进通用 Shell 工具；先用根因修复加工具引导，若后续仍出现再评估独立策略。

## 后果与防回退

- 最小化应用的窗口会出现在 `listWindows:true` 结果中，模型可直接 `focus` 或操作该 `targetWindowId`，服务自动恢复并截图确认，不再需要 `Get-Process` + UIAutomation 兜底。
- 窗口列表可能比以前多出一些最小化窗口条目；现有 64 条上限与自身进程过滤保持不变。
- `GetWindowPlacement` 是只读查询；对无响应/特殊权限窗口失败时回退 `GetWindowRect`，单窗口查询失败仍只跳过该窗口，不中断整体观察。
- 测试已固定“最小化候选窗口仍然保留”；若以后调整窗口过滤，必须保留最小化窗口可观察性，并继续让目标激活路径处理恢复。

## 验证

- `pnpm --filter @answra/desktop exec vitest run test/computer/windowsPure.test.ts test/computer/computerService.test.ts`：49 通过，覆盖最小化候选窗口保留、隐藏/cloaked/tool 窗口排除以及服务目标激活/序列等行为。
- `pnpm --filter @answra/agent exec vitest run test/computer/computerTools.test.ts`：12 通过，覆盖工具描述与观察/动作契约。
- 实测当前最小化 Edge 窗口（HWND `328514`）`GetWindowPlacement` 返回恢复位置 `{left:12,top:0,right:1073,bottom:761}`，`IsIconic=true`；修复后该窗口会被观察列表返回。
- `pnpm verify` 通过（仅 `packages/ui` 的 `composerLayout.browser.test.tsx` 首次因 Vite 动态导入偶发失败，隔离重跑通过；其余测试通过）；`pnpm notes:check`、`pnpm roadmap:check` 通过。
- 已重建 `apps/desktop/out/main`（含 `conversation/worker.cjs`，18:26）；运行中的桌面端需重启后才能加载新窗口枚举与描述。
- 实机复测：重新执行同一 Edge 任务，确认模型直接 `focus` 恢复最小化/被遮挡的 Edge 并操作标签页，不再调用 PowerShell UIAutomation。
