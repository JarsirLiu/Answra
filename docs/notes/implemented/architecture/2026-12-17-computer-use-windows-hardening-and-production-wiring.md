# Note：桌面操控 Windows 平台层加固与生产接线

状态：已实施

> 后续：2026-12-17 通用屏幕坐标输入改造已移除目标窗口绑定/激活、前台窗口身份校验、键盘对 Answra 自身窗口的拒绝与长文本中途焦点校验；窗口身份（含 creation time/UWP 归因）现在只用于只读窗口列表稳定 id。滚轮语义、文本逐字符节流与取消、输入跟踪/释放、生产接线仍有效。当前契约见 [桌面操控改为纯屏幕坐标输入并移除目标窗口模式](../simplification/2026-12-17-computer-use-generic-screen-input.md)。下文关于目标/前台安全边界的表述为历史记录。

## 问题

[可复用的桌面操控执行底座](../../proposed/architecture/2026-12-17-reusable-computer-use-foundation.md) 的第 3 步要求先加固 Windows 平台层，再决定如何把执行器接到生产。原有实现已经能通过 fake 适配器单测，但真实桌面注入存在几类会直接导致误操作或残留输入的问题：

1. `MOUSEEVENTF_HWHEEL` 常量写错，水平滚动会发送错误事件；滚轮 delta 没有统一单位与方向约定。
2. `typeText` 把整段文本塞进一次 `SendInput`，Windows 11 Notepad 等应用可能丢字/重复；长文本也没有取消与时长上限。
3. 点击、快捷键或部分发送失败时可能残留按下的鼠标键/修饰键，取消与 `dispose()` 没有统一释放路径。
4. 窗口身份只有 `nativeId` 与 `processId`；句柄或 pid 被复用、UWP `ApplicationFrameWindow` 归因到 frame host 时，可能把输入打到错误目标。
5. `main/index.ts` 尚未注入执行器，桌面工具在生产默认关闭；而产品决定暂不做审批 UI，因此不能再把审批门禁当作启用的唯一前置。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/schema/computer.ts`：滚轮增量单位常量与 `multipleOf` 契约
  - `apps/agent/src/computer/tools/act.ts`、`descriptions.ts`：滚轮工具 schema 与模型可见说明
  - `apps/desktop/src/main/computer/observationPolicy.ts`、`windowIdentity.ts`：帧指纹/稳定帧判定与窗口身份纯策略
  - `apps/desktop/src/main/computer/ports/computerPlatformAdapter.ts`：`PlatformWindow.processCreationTime`、异步 `typeText`、`releaseInputs`
  - `apps/desktop/src/main/computer/platform/windows/inputInjection.ts`、`keyMap.ts`、`windowsComputerAdapter.ts`：滚轮映射、文本分单元节流、输入跟踪与释放
  - `apps/desktop/src/main/computer/platform/windows/nativeBridge.ts`、`windowQuery.ts`：`GetProcessTimes`、`GetClassNameW`、`EnumChildWindows` 与 UWP CoreWindow 归因
  - `apps/desktop/src/main/computer/computerService.ts`：身份绑定、异步键入信号、`finally`/`dispose` 释放、观察策略复用
  - `apps/desktop/src/main/index.ts`、`computer/index.ts`：Windows + 含 `chat` 的完整 Profile 组合根注入
  - 测试：`apps/desktop/test/computer/`、`apps/agent/test/computer/`、`packages/shared/test/computerSchema.test.ts`
- UI/进程/协议/持久化表面：
  - 不新增 UI、审批状态、worker 帧、IPC 或持久化
  - `main/index.ts` 在 `__ANSWRA_FEATURE_CHAT__ && process.platform === "win32"` 时创建 `ComputerService` 并注入 `AgentService`；退出收口调用 `dispose()`
  - 非 Windows 与 `answer` Profile 不注入执行器，不暴露 `computer.*` 工具
- 相关 Note：
  - [可复用的桌面操控执行底座](../../proposed/architecture/2026-12-17-reusable-computer-use-foundation.md)
  - [对话作为超级入口与桌面操控](../../proposed/feature/2026-12-17-conversation-super-entry-desktop-control.md)
  - [桌面操控动作序列与观察绑定契约](2026-12-17-computer-use-sequence-and-observation-contract.md)

## 决定

- **按产品决定跳过审批门禁并直接启用**：用户明确暂不做审批运行时/UI，审批作为后续独立模块；本次在 Windows 完整 Profile 直接注入执行器，不再等待审批。硬性安全边界全部保留：禁止注入 Answra 自身窗口、前台与完整窗口身份校验、显示器/边界校验、按键白名单与输入上限、取消/失败/退出释放；高风险动作由工具描述引导模型先向用户确认。该决定降低安全门槛，已作为已知风险接受。
- **滚轮语义统一**：共享增量单位 `COMPUTER_SCROLL_DELTA_UNIT = 120`（一格），schema 要求增量是 120 的整数倍；正 `deltaX` 向右、正 `deltaY` 向下。service 原样透传；Windows 平台修正 `MOUSEEVENTF_HWHEEL = 0x1000`，水平直接写入 `mouseData`，垂直因 Win32 `WHEEL` 正值为向上而取反。纯函数 `buildScrollWheelEvents` 覆盖映射与非法值。
- **可靠键入**：`buildTextInputUnits` 把文本拆成逐字符单元（代理对保持在一起，换行转回车），每次 `SendInput` 只发一个单元；默认单元间隔 15ms，总时长上限 20s（`COMPUTER_EXECUTE_TIMEOUT_MS - 10_000`），长文本自动压缩间隔以低于命令/工具超时。`typeText` 改为异步并接收 `AbortSignal`；每个单元前重新检查前台窗口与完整身份，取消立即停止后续字符。
- **输入跟踪与释放**：Windows 注入器按适配器实例跟踪已成功发送的按键/鼠标按下事件；部分发送或异常时先释放已按下输入再返回结构化失败，释放失败会附加到错误信息。`ComputerService` 在每次命令 `finally` 与 `dispose()` 调用 `adapter.releaseInputs()`；`UnsupportedComputerPlatformAdapter` 的释放是显式幂等空操作。
- **稳定窗口身份**：Windows 窗口身份增加 `processCreationTime`（`OpenProcess` + `GetProcessTimes` 的 FILETIME 精确十进制字符串）；`ApplicationFrameWindow` 通过 `Windows.UI.Core.CoreWindow` 子窗口归因到真实 app 进程，找不到则身份为 null，不把 frame host 当目标。服务用 `WindowRegistry` 按 `nativeId + processId + processCreationTime` 分配不透明 id，身份变化会分配新 id；动作前要求双方身份完整且相等，否则 fail-closed。平台注入前同样用完整身份复查前台窗口。
- **纯策略抽离**：新增 `observationPolicy`（截图 SHA-256 指纹、连续稳定帧推进/阈值判定）与 `windowIdentity`（身份键、完整比较）；service 与服务/平台测试复用，不引入实时观察框架。
- 明确不做：审批运行时/UI（后续独立模块）、Windows 实机延迟/非 UWP 实测验收（另行执行）、实时屏幕模式、新原生依赖或编码格式。

## 模块边界

- `packages/shared/src/schema/computer.ts`：只定义跨进程契约与上限；滚轮单位/倍数是共享语义，不包含 Win32 标志。
- `apps/agent/src/computer/`：只更新模型可见 schema/描述，不感知平台映射或进程身份。
- `apps/desktop/src/main/computer/`：`observationPolicy` 与 `windowIdentity` 为平台无关纯模块；`ports/` 只描述 OS 原语；`computerService` 仍不 import Electron/Agent/审批。
- `platform/windows/`：所有 koffi/Win32 调用、UWP 归因、滚轮符号换算、文本节流与按键跟踪都留在此目录；`windowsComputerAdapter` 仍只做薄转发。
- `main/index.ts`：组合根只按编译 Profile 与平台决定是否注入，并在退出收口释放；不复制执行或绑定逻辑。

## 曾考虑的替代方案

- **继续把整段文本一次 `SendInput` 发送，只增加上限**：实现最少，但已知在 Windows 11 Notepad 等应用会丢字/重复；舍弃，改为逐字符单元节流与总时长预算。
- **用同步 sleep（`Atomics.wait`）节流**：不改变异步边界，但会阻塞 Electron main 事件循环、让取消和窗口重绘都卡住；舍弃，改为异步可中止延时。
- **只在服务层失败/取消时调用释放，不跟踪部分发送**：无法处理 `SendInput` 只接受一部分事件导致的中途按下状态；舍弃，平台层按实际接受的事件更新按下状态并释放。
- **继续只比较 HWND + pid**：HWND 与 pid 都可能被系统复用，UWP frame host 还会把目标归因错；舍弃，增加 creation time、UWP CoreWindow 归因和身份不可用 fail-closed。
- **等待审批门禁完成后才注入执行器**：安全默认更保守，但用户明确当前不做审批且希望先让功能运行；舍弃审批阻塞，保留硬边界并把风险记入后续独立模块计划。

## 后果与防回退

- 生产 Windows 完整 Profile 现在默认拥有桌面输入能力，且没有逐动作确认；模型必须继续遵守 `COMPUTER_UNTRUSTED_SCREEN_GUIDANCE` 对不可逆/高风险动作先询问用户。不能把它当作审批门禁的等价物，也不能在未更新产品决定前声称已有审批保护。
- 所有成功观察现在依赖窗口完整身份；读不到 creation time 的受保护/异常窗口可以出现在观察列表，但动作会 fail-closed。新增平台适配器必须提供 `processCreationTime` 与 `releaseInputs`，否则无法通过端口契约。
- 滚轮 schema 现在拒绝非 120 整数倍的增量；旧调用方若传任意小整数会得到 `invalid-command`，这是有意的单位统一。
- `typeText` 现在是异步方法且必须屏蔽取消；任何新的平台输入原语若可能长时间运行，应沿用 `AbortSignal` 与 `releaseInputs`，不要复制阻塞循环。
- 逐字符节流会显著拉长中长文本动作耗时；总预算保证在命令超时内收口，但模型应按返回的 `elapsedMs`/`stable` 判断后续动作，不重复盲打。
- 审批运行时/UI 仍未实现；未来在 `core/tool/` 增加通用门禁时不应把审批状态塞进 `computerService`。

## 验证

- `pnpm --filter @answra/shared exec vitest run test/computerSchema.test.ts`：6 通过（含滚轮 120 倍数约束）。
- `pnpm --filter @answra/agent exec vitest run test/computer`：13 通过（含滚轮工具描述/校验）。
- `pnpm --filter @answra/desktop exec vitest run test/computer`：54 通过（含按键/滚轮规划、文本单元与节流、FILETIME/UWP 归因、观察策略、窗口身份、身份变化 fail-closed 与失败/取消/dispose 释放）。
- `pnpm --filter @answra/shared typecheck`、`@answra/agent`、`@answra/desktop` typecheck 通过。
- 尚未在 Windows 11 真机上验证 `SendInput` 节流兼容性、UWP 窗口交互、取消释放与批次延迟；下一步需实机验收并记录结果。审批 UI/运行时留待独立后续模块。
