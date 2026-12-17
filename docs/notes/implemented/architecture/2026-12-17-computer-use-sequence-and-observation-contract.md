# Note：桌面操控动作序列与观察绑定契约

状态：已实施

> 后续：2026-12-17 通用屏幕坐标输入改造已移除 `expectedWindowId` / `targetWindowId`、`expectedObservationId`、观察登记表/TTL 与逐步前台校验；`sequence` 仍保留，但现在只共享 `displayId`、按屏幕坐标与当前键盘焦点严格串行，首次失败即停并返回进度。当前契约见 [桌面操控改为纯屏幕坐标输入并移除目标窗口模式](../simplification/2026-12-17-computer-use-generic-screen-input.md)。下文目标/观察绑定细节为历史记录。

## 问题

[可复用的桌面操控执行底座](../../proposed/architecture/2026-12-17-reusable-computer-use-foundation.md) 指出，如果模型每个动作都要单独调用一次工具，就会产生多次模型往返；同时单命令结果没有可绑定的观察标识，服务层也无法让一次工具调用执行同一目标下的有序短链。本变更先落地该提案的第 1–2 步，让共享契约、`computerService` 与 `ComputerAct` 具备可复用的批次执行与观察绑定能力，而不提前引入审批、生产接线或实时屏幕模式。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/schema/computer.ts`：`sequence` 动作步骤/命令、观察 `observationId` 与 `frameFingerprint`、步骤时序 `steps`、失败进度字段与上限常量
  - `apps/desktop/src/main/computer/computerService.ts`：批次单队列槽位执行、逐步目标/观察绑定检查、失败即停、一次最终观察、观察登记表与 TTL
  - `apps/agent/src/computer/tools/act.ts`、`descriptions.ts`、`format.ts`、`runtime.ts`：`ComputerAct` 的 `sequence` 参数映射、步骤时序与失败进度格式化
  - `apps/agent/src/computer/testing/fakeComputerExecutionPort.ts`：fake 观察补齐新字段与序列步骤时序
  - 测试：`packages/shared/test/computerSchema.test.ts`、`apps/agent/test/computer/`、`apps/desktop/test/computer/computerService.test.ts`
- UI/进程/协议/持久化表面：
  - 沿用现有 `computer-execute` / `computer-execute-cancel` 窄帧，不新增 worker 帧或通用 RPC
  - 不改变 renderer、transcript 或持久化；观察登记表只在 desktop 内存中有界保存目标与时间元数据，不保存截图 bytes
  - 本增量未改生产入口；后续已由[桌面操控 Windows 平台层加固与生产接线](2026-12-17-computer-use-windows-hardening-and-production-wiring.md)完成平台加固与无审批生产接线
- 相关 Note：
  - [可复用的桌面操控执行底座](../../proposed/architecture/2026-12-17-reusable-computer-use-foundation.md)
  - [对话作为超级入口与桌面操控](../../proposed/feature/2026-12-17-conversation-super-entry-desktop-control.md)

## 决定

- 共享契约新增 `method: "sequence"`：外层携带 `displayId`、`expectedWindowId` 与可选 `expectedObservationId`，`steps` 只接受 `move/click/scroll/type/key` 动作（禁止嵌套、`observe`、`launch-app`），最多 `COMPUTER_SEQUENCE_MAX_STEPS = 8` 步。
- 每次成功观察返回不透明 `observationId`（`observation-N`）与 `frameFingerprint`（截图 SHA-256 十六进制）；动作可携带 `expectedObservationId`，服务校验观察仍存在、显示器/窗口与命令目标一致且未超过 `observationTtlMs`（默认 60s），否则在注入前 fail-closed。观察登记表容量有界，淘汰即失效。
- `computerService` 的 `sequence` 在现有 FIFO 队列的一个槽位内严格按步骤顺序执行；每步注入前重新检查取消信号、前台窗口、自身进程排除、预期窗口、显示器解析与窗口所属显示器，任一步失败或取消立即停止且不重试；成功只做一次有界稳定等待与最终截图，返回最终观察和每步 `steps` 时序；失败返回 `completedSteps`、`failedStepIndex` 与已完成步骤时序，不伪造最终观察。
- `ComputerAct` 的输入 schema 暴露单个动作或 `sequence`（步骤共享同一目标）；scroll 步骤同样要求 `x/y` 成对；结果格式化输出步骤时序和不含键入文本的动作摘要。
- 本增量明确不做：审批运行时/UI、`main/index.ts` 生产接线、观察策略纯模块抽离、Windows 平台层加固（进程 creation time、UWP 归因、输入注入修复）与实时屏幕模式。除审批运行时/UI 与实时屏幕模式外，平台加固、纯模块抽离与生产接线已由后续[桌面操控 Windows 平台层加固与生产接线](2026-12-17-computer-use-windows-hardening-and-production-wiring.md)落地；审批仍待独立模块。

## 模块边界

- `packages/shared/src/schema/computer.ts`：唯一跨进程命令/结果 DTO 与 zod 边界；不出现原生句柄、Electron、工具实现或审批状态。
- `apps/desktop/src/main/computer/computerService.ts`：唯一执行编排者，负责队列、批次、目标/观察绑定、稳定等待、捕获、时序与错误归一化；不感知 Agent 工具、prompt、审批或 renderer。
- `apps/agent/src/computer/`：只做工具参数校验、命令映射、结果格式化与 fake；不 import desktop/Electron，不持有执行状态。
- `apps/desktop/src/main/computer/ports/computerPlatformAdapter.ts` 与 `platform/windows/`：本阶段未改 OS 原语契约；`computerService` 仍只通过端口调用平台能力。

## 曾考虑的替代方案

- **让模型每步继续单独调用工具，只在 Agent 层循环多个命令**：实现更简单，但每个动作仍多一轮模型推理与截图回传，且多个工具调用之间可能被其他会话插入；舍弃，改为服务层批次。
- **给 `sequence` 每步重复写完整目标字段**：步骤可以各自绑定不同窗口，但会把“同一目标短链”变成跨窗口脚本，扩大风险；舍弃，外层统一绑定并在每步前重新校验。
- **每次动作前额外截图并比较指纹来判定观察新鲜度**：像素级新鲜度更强，但每一步都增加捕获延迟与成本；当前只做目标匹配、TTL 与有界登记表，把帧指纹留给后续观察策略/实时模式，图像级 stale 检查未实现。
- **把 `sequence` 作为新的工具或通用 DSL**：需要新工具/解析器和安全校验层，重复现有 `ComputerAct` 入口；舍弃，先扩展同一个 `computer.act` schema。

## 后果与防回退

- 批次把多个注入放进同一队列槽位；中途弹窗或窗口变化可能使后续步骤打到旧位置，只能依靠逐步重新校验、失败即停、步骤上限 8 与描述中的“不批处理大变化”约束降低风险，不能完全消除。
- `observationId` 与 `frameFingerprint` 现在是所有成功观察的必填字段；任何构造 `ComputerObservation` 的新适配器/fake/测试必须提供它们。旧调用方不传 `expectedObservationId` 时语义不变。
- 失败结果新增可选进度字段，旧错误码与纯失败形状保持兼容；工具描述和格式化必须继续不泄露键入文本。
- 观察登记表与 native id 表一样只在内存中有界保存；淘汰或 TTL 过期后绑定该观察的动作 fail-closed。
- 本增量交付时生产 `main/index.ts` 尚未接线；当前已按产品决定在 Windows 完整 Profile 无审批注入执行器（见[桌面操控 Windows 平台层加固与生产接线](2026-12-17-computer-use-windows-hardening-and-production-wiring.md)），审批运行时/UI 仍暂缓，不能把模型确认引导当作审批门禁。

## 验证

- `pnpm --filter @answra/shared exec vitest run test/computerSchema.test.ts`：6 通过（含 sequence 合法/非法边界、观察元数据、失败进度）。
- `pnpm --filter @answra/agent exec vitest run test/computer`：13 通过（含 sequence 映射/格式化/失败进度、端口适配器）。
- `pnpm --filter @answra/desktop exec vitest run test/computer`：41 通过（含队列隔离、步骤失败即停、逐步前台变化、取消进度、观察绑定 TTL）。
- `pnpm --filter @answra/shared typecheck`、`@answra/agent`、`@answra/desktop` typecheck 通过。
- 尚未进行 Windows 11 实机批次延迟与取消释放验证；平台层加固与单测已由后续 Note 完成，实机验收仍待执行并跟踪在 RM-0008。
