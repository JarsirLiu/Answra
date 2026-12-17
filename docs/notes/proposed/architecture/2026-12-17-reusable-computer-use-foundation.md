# Note：可复用的桌面操控执行底座（按需工具、有界任务与未来实时模式共用）

状态：提案

> 进度：2026-12-17 桌面操控已改为纯屏幕坐标输入，动作只绑定 `displayId` 与屏幕坐标，`type`/`key` 直接发给当前系统键盘焦点；`targetWindowId`、`expectedObservationId`、`focus`、自动激活与观察 TTL 已移除。详见 [桌面操控改为纯屏幕坐标输入并移除目标窗口模式](../../implemented/simplification/2026-12-17-computer-use-generic-screen-input.md)。下文第 2 节及安全边界/验收中关于目标窗口绑定、自动激活与逐步前台校验的内容为历史提案，不再对应当前实现。

## 问题

[对话作为超级入口与桌面操控](../feature/2026-12-17-conversation-super-entry-desktop-control.md) 已经确定了单一 `conversation.general` Bot、`computer.observe` / `computer.act` / `computer.app` 工具和 Windows-first 的方向，并已落了一部分执行侧代码。但如果只按“模型每次调用一个命令”继续加功能，下面这些问题会让后续的批量操作、有界屏幕任务或实时屏幕模式各自复制一套执行语义：

1. **每个动作一个模型回合，延迟无法收敛**：点击、键入、回车需要三次工具调用，每一轮都要等模型推理和截图回传。缺少“同一目标下顺序执行多个动作并只返回最终完成观察”的底座契约。
2. **目标绑定与观察新鲜度没有统一基础**：早期动作绑定 `displayId + expectedWindowId` 且要求前台匹配；后续已改为显式 `targetWindowId`（由服务自动激活）与稳定窗口身份/观察绑定。若缺少统一保护，批量动作或实时动作会各写一遍。
3. **观察、稳定等待和截图策略混在服务流程里**：`computerService` 同时负责队列、目标校验、坐标映射、settle 等待、JPEG 捕获和时序；后续若要接变化帧/帧指纹/流式观察，容易复制 `screenCapture`、自身窗口保护或稳定判断。
4. **审批与硬安全边界还没分开落地**：通用工具审批门禁尚未实施。若把审批、任务授权或 UI 文案写进 `computerService`，未来工具模式、有界任务和实时模式会产生不同的安全语义。
5. **时序与事件只有单次结果**：现有 `ComputerObservation` 已有动作/捕获/稳定等待时间，但没有可复用的执行时序/观察器边界；未来任务卡或实时状态若各自计时，会与工具结果不一致。
6. **输入注入的安全能力容易被模式特化**：按键事件标记、按住键跟踪、取消时释放、用户输入接管随着模式增加很容易在每个入口各写一份；这些应是平台/服务层共享原语。

产品层面已经决定：**实时屏幕任务模式后面再做，现在不新增独立 Bot、不默认持续推屏、不推翻“工具是唯一截图触发”的约定。** 本提案只做与入口无关的底座，让未来任何模式都在同一套执行、观察、审批和时序上组合，而不是先建一套实时框架。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/schema/computer.ts`：目标绑定、观察元数据、动作序列/批次、共享时序契约与边界校验
  - `apps/agent/src/computer/`：工具到执行端口的映射、结果格式化、fake；不持有审批或平台状态
  - `apps/agent/src/core/tool/`：通用工具审批门禁的接入点（审批运行时本体仍按既有桌面操控提案独立实施）
  - `apps/desktop/src/main/computer/computerService.ts`：进程级串行队列、批次执行、取消、目标绑定、稳定观察、时序与释放
  - `apps/desktop/src/main/computer/geometry.ts` 与新的观察策略纯模块：坐标映射、显示器选择、稳定帧/帧指纹/变化判断
  - `apps/desktop/src/main/computer/ports/computerPlatformAdapter.ts`、`platform/windows/`：OS 原语、窗口/进程身份、捕获、输入注入、应用启动；保持薄适配
  - `apps/desktop/test/computer/` 与 `packages/shared/test/`：批次、取消、绑定、观察策略、平台适配契约测试
  - `apps/desktop/src/main/agent/agentWorkerHost.ts`、`agentService.ts`、`apps/agent/src/worker/protocol.ts`：沿用窄 `computer-execute` / `computer-execute-cancel` 帧；本提案不新增通用 RPC
- UI/进程/协议/持久化表面：
  - 不新增持久化表、不改变会话 transcript；截图仍只作为工具结果的临时观察
  - 不改变 worker/renderer 边界；renderer 不参与执行
  - 审批门禁和后续任务 UI 消费统一的动作摘要与时序，不在 computer 模块里造审批状态机
  - 若增加批量输入/结果字段，必须保持向后可解析并更新工具描述与格式化
- 相关 Note：
  - [对话作为超级入口与桌面操控](../feature/2026-12-17-conversation-super-entry-desktop-control.md)
  - [产品方向与 Agent 底座](2026-10-20-product-direction-and-agent-foundation.md)
  - [桌面操控动作序列与观察绑定契约](../../implemented/architecture/2026-12-17-computer-use-sequence-and-observation-contract.md)：本提案第 1–2 步的已实施增量
  - [桌面操控 Windows 平台层加固与生产接线](../../implemented/architecture/2026-12-17-computer-use-windows-hardening-and-production-wiring.md)：本提案第 3 步平台加固与生产接线的已实施增量
  - [桌面操控通用滚轮缩放与观察区域放大](../../implemented/architecture/2026-12-17-computer-use-scroll-modifiers-and-observation-region.md)：通用修饰键+滚轮缩放与只读区域观察增量
  - [桌面操控改为显式目标窗口绑定与自动激活](../../implemented/architecture/2026-12-17-computer-use-target-window-activation.md)：动作目标改为 `targetWindowId`、服务自动激活/恢复目标窗口与 `focus` 方法增量
  - [桌面操控目标窗口观察、自身截图排除与重复截图收敛](../../implemented/architecture/2026-12-17-computer-use-targeted-observe-and-screenshot-efficiency.md)：`observe(targetWindowId)` 目标观察、自身窗口捕获保护生效等待、同批桌面截图只留最新帧与少重复截图引导增量
  - [桌面操控完整屏幕帧跨 Step 保留与区域截图共存](../../implemented/architecture/2026-12-17-computer-use-retained-full-screen-frame.md)：完整桌面帧按 Turn 内存保留、每步请求附带最新整屏，区域截图作为额外放大视图不替换整屏
  - [窗口观察列表包含最小化窗口，避免桌面操控退化到 Shell/UI Automation](../../implemented/bug-fix/2026-12-17-computer-use-minimized-windows-in-window-list.md)：最小化顶层窗口保留在只读列表并用恢复位置展示；工具说明禁止用 Shell/UIA 绕路
  - [桌面操控改为纯屏幕坐标输入并移除目标窗口模式](../../implemented/simplification/2026-12-17-computer-use-generic-screen-input.md)：移除目标窗口绑定/自动激活/观察 TTL/键盘窗口守卫，动作只绑 `displayId` 与屏幕坐标

## 提案

### 1. 分层与唯一执行路径

所有入口共享一条执行链，只有“谁发起、何时发起、如何呈现”不同：

```text
入口/节奏层（可按阶段增加，不复制执行）
  ├─ conversation 工具调用：computer.observe / computer.act / computer.app
  ├─ 有界屏幕任务（后续）：批处理 + 任务卡 + 停止/暂停
  └─ 实时屏幕模式（后续）：变化帧流 + 实时模型/工具调用
                         │
                         ▼
Agent 能力层
  ComputerExecutionPort + 通用工具审批门禁 + 结果格式化 + fake
                         │
                         ▼
desktop 执行服务（唯一执行者）
  computerService：FIFO 队列、批次、取消、目标绑定、坐标映射、
                  稳定观察、截图、时序、错误归一化、dispose/释放
                         │
                         ▼
平台适配层
  ComputerPlatformAdapter：窗口/显示器事实、捕获、输入、启动
    ├─ platform/windows/
    ├─ platform/unsupported/
    └─ 未来 platform/<os>/
```

- `computerService` 是进程级唯一执行所有者，跨会话串行；任何模式都不能绕过它直接调 `platform/windows/`。
- 入口层不得重新实现坐标映射、前台/窗口校验、稳定等待、取消或截图；只能选择命令、批次和呈现。
- 服务层不持有会话/Turn/审批状态，不读配置、不拼 prompt、不生成用户文案；审批与业务状态留在既有层。

### 2. 目标绑定与观察新鲜度契约

把“动作只能打到对方看到的那个目标”升级为共享契约，而不是只靠工具调用前的约定：

- **目标身份**：
  - 跨进程仍只传不透明 `displayId` / `targetWindowId`，不暴露原生句柄。
  - 平台内部 `PlatformWindow` 增加稳定身份信息（至少 `processId` + 进程 creation time；Windows 实现用 `OpenProcess`/`GetProcessTimes` 读取；无法取得身份的窗口在需要绑定时按失败处理）。
  - 每个动作前按 `targetWindowId` 重新解析并重新查询真实窗口，校验目标身份、显示器与边界；目标不在前台时由服务显式激活，前台只作为注入瞬间的竞态校验；任一失败返回结构化失败，不注入。
  - Windows 的 UWP `ApplicationFrameWindow` 归属按既有平台适配策略处理（通过 `CoreWindow` 子窗口归因到真实 app 进程），不把 frame host 当成目标 app。
- **观察与动作绑定**：
  - `observe` 及动作完成观察产生不透明 `observationId`（或等价的观察序号）与已有时间字段；后续动作可选携带 `expectedObservationId`（取自观察的 `observationId`），服务校验其仍属于当前目标且未过期。
  - 服务保存有界的最近观察元数据（目标、窗口 bounds、截图指纹/时间），不持久化、不把截图 bytes 留在内存表之外；被淘汰的 id fail-closed。
  - 对需要像素级新鲜度的场景可提供低分辨率帧指纹/区域 diff 纯函数，作为 stale 判定和 settle 判定的共享基础；具体阈值由服务选项统一配置。
- 单次命令使用 `displayId + targetWindowId` 必填语义（`focus` 只需 `targetWindowId`）；新的观察绑定是增量契约，引导模型使用最近一次观察。

### 3. 动作序列（批次）契约与执行语义

一次模型回合内可以顺序执行一组可预测的动作，但**批次只是同一执行底座的有序步骤，不是新执行路径**：

```text
ComputerExecuteCommand
  ├─ observe / move / click / scroll / type / key / launch-app（保持现有单命令）
  └─ sequence { steps: [action step, ...] }（新增，第一阶段只接受状态变更动作）
```

- 批次上限、单个命令上限继续由 shared schema 常量冻结（例如沿用现有输入上限并增加合理的最多步数）；不合法批次在入库前返回 `invalid-command`。
- `sequence` 在一个队列槽位内严格串行执行，期间不会被其他会话的工具调用插入；其他命令仍在 FIFO 等它完成，保证跨会话输入不交错。
- 每一步执行前都检查 `AbortSignal`、队列 dispose、目标绑定（目标窗口身份/显示器/边界与目标仍在前台）；序列开始时激活一次目标，之后用户切走焦点立即停止，任一步失败/取消立即停止，不执行后续步骤，**不自动重试有副作用动作**。
- 每个步骤记录自己的动作开始/完成时间；整批完成后做一次有界稳定等待与最终截图，返回最终 `ComputerObservation` 和每步时序摘要。中途失败返回结构化失败与已完成/失败步骤摘要，不伪造最终成功观察。
- 批次只用于画面可预测的短链（如“点输入框 → 输入文本 → 回车”）；打开应用、页面大跳转、等待未知弹窗这类大变化不放进同一批，由模型在动作结果后重新观察。该约束写入工具 description，不写 system prompt。
- 工具侧保持单一 `computer.act` 入口：接受单个动作或有序 `steps` 列表，内部映射到单命令或 `sequence`；`computer.observe` / `computer.app` 不变。审批门禁展示完整步骤摘要后一次性决定，不把步骤拆成隐藏的二次授权。

### 4. 服务层职责与观察策略抽离

`computerService` 继续是平台无关执行服务，但把可复用的纯策略从流程中抽出来：

- **几何与坐标**：`geometry.ts` 保持归一化坐标到物理像素、显示器选择、截图尺寸等纯函数，任何入口共用。
- **观察策略**：新增平台无关的 `observationPolicy`（名称以实现为准），负责连续稳定帧判定、变化/帧指纹比较、超时返回 `stable: false`、截图缩放/JPEG 参数策略；捕获本身仍走 `ComputerPlatformAdapter`。
- **执行时序**：共享 schema 定义统一的动作/队列/稳定等待/捕获耗时字段；服务产出，Agent 格式化、UI 工具卡和未来任务卡都消费同一份，不在入口各自计时。
- **可选执行观察端口**：先由工具结果携带时序满足当前需求；只有任务卡/实时模式出现第二个消费者时，才在服务边界增加可选的执行事件观察器（queued/started/completed/cancelled），不提前新增 worker 帧或持久化事件。
- **取消与释放**：继续在排队、动作前、稳定等待、捕获各阶段检查；批次取消在步骤间检查；服务 `dispose()` 取消运行与排队工作并拒绝后续执行。输入注入层的按住键/按钮释放与用户接管能力作为平台/服务共享能力逐步补齐，不按模式分支。

### 5. 安全与审批分层

> 实施进度（2026-12-17）：按产品决定，通用审批门禁与审批 UI 暂缓为独立的后续模块；Windows 完整 Profile 已在无审批门禁下注入执行器。当前硬边界为：自身窗口从截图与观察列表排除、显示器/坐标边界、输入白名单与上限、取消/失败/退出释放、截图捕获保护；不再按窗口身份校验或拦截鼠标/键盘输入（见[桌面操控改为纯屏幕坐标输入并移除目标窗口模式](../../implemented/simplification/2026-12-17-computer-use-generic-screen-input.md)）。高风险动作继续由工具描述的不可信屏幕/确认引导约束模型。后续审批模块在 `core/tool/` 独立接入，不改变 `computer` 能力模块或 `computerService`。

- **通用审批门禁在 `core/tool/`**：是否需要用户确认、任务级信任、拒绝后的模型反馈由通用工具门禁决定；`computer` 能力模块只把结构化命令/步骤交给它。
- **`computerService` 只执行硬性安全**：
  - 禁止向 Answra 自身窗口注入；
  - 前台/目标身份/窗口边界校验；
  - 按键白名单、文本/参数上限、坐标范围；
  - 超时/取消/失败后的清理与错误归一化；不执行审批、不判断任务语义。
- 单命令、批次和未来实时工具调用走同一审批策略与同一硬安全实现；不因入口不同降低目标校验或跳过自身窗口保护。
- 审批 UI 的问题摘要由结构化命令生成（动作类型、目标窗口、文本/快捷键等），不能只展示模型自由文本；具体审批运行时与 UI 卡片仍按桌面操控提案实施。

### 6. 为未来实时模式保留的缝

本提案不实现实时屏幕模式，但保证未来接线不需要重写执行层：

- 可复用的下层：平台窗口/显示器事实、屏幕捕获源、自身窗口排除/捕获保护、几何映射、帧指纹/变化判断、串行执行、目标绑定、审批、时序、错误码。
- 未来实时模式只新增其自身部分：任务期变化帧采样/推流与背压、实时模型/provider 会话编排、显式进入/退出与屏幕共享提示、预算/帧率限制、实时观察与工具调用的映射。
- 不在本次引入：持续推流协议、H.264/视频编码、实时模型 provider、第二个 Bot、屏幕任务领域或自动首图；这些需要单独提案与产品决定。

## 模块边界

- `packages/shared/src/schema/computer.ts`：唯一跨进程 DTO、zod、错误码、上限与共享时序类型；不出现 Electron、Win32 句柄、工具实现或审批状态机。
- `apps/agent/src/computer/`：桌面工具能力模块，只依赖 `ComputerExecutionPort` 与 shared schema；负责工具参数校验、命令映射、结果格式化、fake；不 import Electron、desktop、conversation 或审批实现。
- `apps/agent/src/core/tool/`：通用工具注册、执行与（后续）审批门禁；不识别 `computer.*` 工具名特判。
- `apps/desktop/src/main/computer/computerService.ts`：平台无关执行编排（队列、批次、取消、目标绑定、观察、时序、错误归一化、dispose）；不 import Agent、prompt、审批 UI 或 renderer 代码。
- `apps/desktop/src/main/computer/observationPolicy.ts`（或同等纯模块）与 `geometry.ts`：纯函数策略，可在非 Windows 单测；不直接调用 Electron/Win32。
- `apps/desktop/src/main/computer/ports/computerPlatformAdapter.ts`：OS 原语端口；平台适配器不感知工具语义、审批或跨进程 DTO。
- `apps/desktop/src/main/computer/platform/windows/`：所有 Win32/koffi/Electron 捕获细节集中于此；其他平台走 `unsupportedAdapter` 或未来对应目录。
- `apps/agent/src/worker/protocol.ts` 与 desktop worker host：只做窄 `computer-execute` / `computer-execute-cancel` 帧与分发；不为未来模式预留通用 RPC 或流式帧。

## 曾考虑的替代方案

- **不增加批次，继续让模型每步发一次工具调用**：实现最简单，但每个动作都多一轮模型推理与截图回传，无法解决主要延迟来源；舍弃。批次作为同一执行服务的可复用契约，先解决可预测短链。
- **让工具模式、有界任务、实时模式各自持有队列/输入/截图执行器**：每个模式可以单独优化，但会复制目标绑定、取消、稳定等待、自身窗口保护和错误语义，后续安全修复需要改多处；舍弃，保留单一 `computerService` 与平台适配层。
- **现在就实现完整实时屏幕框架（推流协议、视频编码、实时模型、任务域）**：能提前对齐 Freefall 的形态，但当前没有明确产品场景和数据证明需要持续推流，且违反“不新增模式/不默认持续截图”的既有决定；舍弃，未来满足条件后另立提案，仅复用本底座。
- **把审批/任务授权/会话状态放进 `computerService`**：执行器可以少一个门禁调用，但会把策略和业务状态混入平台服务，无法被工具、任务和实时模式共用，也破坏 Agent/desktop 边界；舍弃，审批留在通用工具门禁。
- **把批次做成模型自由文本 DSL（类似外部实现的逐行命令）**：流式输出可以更早执行，但需要新解析器、prompt 格式和安全校验层，和现有工具 schema/格式化重复；舍弃，当前只扩展结构化 DTO 的有序步骤，保留未来按需评估的余地。
- **用新的 primitive 绕过现有平台适配器或让 desktop 代执行 Agent 工具逻辑**：会破坏已有依赖方向、审批和可测试性，也会让 CLI/其他宿主无法复用；舍弃。

## 验收标准

- 可观察结果：
  - 当前工具模式仍只有 `computer.observe` / `computer.act` / `computer.app` 三个入口；单命令行为、工具结果格式（含完成截图与时序）和审批边界不回归。
  - `computer.act` 接受的动作序列在一个队列槽位内严格按步骤顺序执行；跨会话调用不会插入批次中间；步骤失败/取消立即停止，不自动重试，不继续后续注入。
  - 批次成功只做一次最终完成观察并返回最终截图与每步时序；失败返回结构化错误和步骤摘要；所有动作只绑定 `displayId` 与屏幕坐标（当前实现，见[通用屏幕坐标输入 Note](../../implemented/simplification/2026-12-17-computer-use-generic-screen-input.md)）。
  - 观察/稳定判断/几何纯策略可在任意平台测试；worker/renderer 不新增执行通道，不新增持久化数据。
- 自动化验证：
  - shared schema：单命令与批次上限、非法批次、结果/时间字段校验；旧单命令用例保持通过。
  - desktop service fake：FIFO 跨会话不交错、批次逐步取消/失败即停、每步前台变化拒绝、最终截图与每步时序、dispose、资源/状态未泄漏；观察策略纯函数覆盖稳定超时、帧指纹、坐标映射。
  - Agent：`computer.act` 单动作/步骤映射、格式化不泄露键入文本、拒绝不终止 Turn 的模型可见反馈；既有 computer 工具测试保持通过。
  - 后续审批门禁测试覆盖批次摘要展示、同意/拒绝/取消和取消时不注入。
- 需要的实机验证：
  - Windows 11 上验证记事本短链“点击输入框 → 输入文本 → 快捷键”的完成截图、每步时序和总延迟；记录 P50/P95。
  - 验证批次中途切换前台窗口/移动窗口/弹出大变化时立即停止且无后续输入；取消/超时后不残留按住键或鼠标按钮。
  - 验证 Answra 自身窗口不出现在截图且不能被注入；多显示器/DPI 场景下坐标与窗口身份仍正确。
  - 记录与现有单命令路径的延迟对比，确认批次收益大于额外检查成本。

## 风险

- 批次让模型在一个队列槽位里连续注入多个动作，若中间出现弹窗或窗口变化，后续动作仍可能打到旧位置；通过逐步重新校验目标、失败即停、限制短步骤、不批处理大变化、后续观察绑定/帧指纹以及不自动重试降低风险，不能完全消除。
- 目标身份增加进程 creation time 和 UWP 归因会引入 Win32 查询失败路径与 koffi 兼容风险；必须 fail-closed 并保留 fake/实机验证，不能把“读不到身份”当成匹配成功。
- 批次结果与观察元数据扩展可能改变 shared schema 和工具格式化；需要增量字段、兼容旧调用方和严格 zod 边界测试，避免把大截图/旧观察留在内存或 transcript。
- 抽离观察策略时容易把 settle 超时、截图上限或自身窗口保护改坏；先保持现有默认值和已有 `computerService` 测试全部通过，再接入批次。
- 若为了“以后实时”提前在服务里加入过多通用事件/流框架，会违反当前按需抽象纪律；观察器/流式协议必须等第二个真实消费者出现再引入。
- 审批门禁尚未实施前，批次仍只能作为共享执行能力存在，不能因为 batch 完成就默认把 `computerEnabled` 打开；生产接线仍要等待审批运行时与 UI 就绪。
