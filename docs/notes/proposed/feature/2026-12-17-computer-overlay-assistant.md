# Note：后台桌面操控与透明引导层

状态：提案

## 问题

当前桌面操控已经能观察屏幕并注入鼠标、键盘动作，但用户只能从对话文本和返回截图推断 AI 正在操作哪里。用户希望 AI 在后台工作，桌面只保留 Answra 的低打扰提示，并在真实目标位置显示光圈、路径和区域标记。

如果把完整对话窗口、截图或任意网页内容放到桌面前景，会增加遮挡、焦点争用和截图反馈的风险。引导层需要和真实输入共享坐标，同时不能成为新的输入目标或新的执行路径。

## 涉及范围

- 代码/模块：
  - `apps/desktop/src/main/windowSurfaceRegistry.ts`：注册新的 `computer-overlay` 窗口角色和置顶策略
  - `apps/desktop/src/main/windowCaptureProtection.ts`：确保引导层不进入 computer 截图
  - `apps/desktop/src/main/computer/`：由桌面操控服务发布动作反馈和清理信号
  - `apps/desktop/src/renderer/`、`apps/desktop/src/preload/`：引导层渲染与受限 IPC 转发
  - `packages/shared/src/schema/`：唯一的引导场景、图形原语和生命周期 DTO
  - `packages/ui/`：仅在需要共享视觉 token 或纯渲染组件时扩展，不承载 Electron 窗口生命周期
- UI/进程/协议/持久化表面：
  - 新增一个透明、非激活、鼠标穿透的 Electron BrowserWindow，默认覆盖当前活动显示器
  - Agent worker 不直接控制窗口，desktop main 是引导层的唯一 writer
  - 不新增会话数据库表，不把截图或动画帧写入 transcript
- AI 操作期间不弹出完整主对话面板，只保留引导层和可选的极小状态提示
- 相关 Note：
  - [桌面操控执行底座](../architecture/2026-12-17-reusable-computer-use-foundation.md)
  - [对话作为超级入口与桌面操控](2026-12-17-conversation-super-entry-desktop-control.md)
  - [桌面操控截图坐标网格](../../implemented/bug-fix/2026-12-17-computer-use-coordinate-grid.md)

## 提案

### 1. 引导层是桌面表现面，不是第二个执行器

新增 `computer-overlay` 窗口角色，复用 `windowSurfaceRegistry` 的窗口注册、非激活和置顶策略。窗口由 desktop main 创建和销毁，renderer 只消费经过 schema 校验的场景快照。

窗口具备以下行为：

- 透明、无边框、跳过任务栏、不可聚焦、鼠标事件穿透
- 只覆盖当前活动显示器，沿用 `ComputerAct` 的 `displayId` 和 `0~1000` 坐标
- 使用 Canvas 或 SVG 绘制有限图形，不加载远程内容，不执行模型提供的 HTML、CSS 或 JavaScript
- 启动、动作完成、取消、超时、Agent 断开和应用退出时清理场景
- 开启 `setContentProtection(true)`，避免标记进入桌面截图；保护失败时记录状态并停止显示需要截图一致性的标记

输入仍只经过现有 `computerService` 和 Windows 平台适配器。引导层不接收点击，也不改变键盘焦点。

### 2. 图形原语采用固定白名单

第一阶段只支持以下原语：

- `pointer`：在动作坐标显示光标光圈和点击脉冲
- `highlight-rect`：标记矩形区域
- `circle`：圈出按钮或图标
- `path`：显示有限长度的移动轨迹
- `label`：显示短文本说明
- `progress`：显示当前动作状态

每个元素包含 `displayId`、归一化坐标、颜色 token、持续时间和动画类型。路径点数、文本长度、元素数量和 TTL 由 shared schema 限制。颜色只能使用 Answra 预定义 token，避免模型传入任意 CSS。

### 3. 动作反馈由桌面服务自动生成

普通动作不要求模型额外规划动画：

- `move` 自动显示短路径
- `click` 自动显示点击光圈
- `scroll` 显示目标位置和方向提示
- `type` / `key` 显示短暂目标提示
- `observe.region` 显示区域框

模型需要解释复杂目标时，才调用一个受限的引导命令来显示圈选、箭头或说明。这个命令只提交结构化场景，不拥有桌面输入权限，也不能绕过 `computerService`。

### 4. 默认的低打扰运行表现

不新增“后台模式”配置，也不让用户在多个模式之间切换。只要 AI 正在调用桌面操控工具，完整主对话面板就保持现有的隐藏/隐身状态，桌面前景只显示透明引导层和可选的极小状态提示。

- Agent worker 和 `computerService` 继续运行，主窗口不参与动作执行
- 引导层默认只显示动作光圈、短轨迹和错误提示
- 用户仍通过现有快捷键呼出主对话窗口
- 用户移动鼠标、按键或主动呼出主窗口时，当前动作不自动改写目标，后续阶段再增加用户接管策略
- 当前动作结束、取消、超时或 Agent 断开时自动清空场景

这个运行表现不自动开启持续屏幕推流。模型仍按现有 `computer.observe` 和 `computer.act` 工具获取观察与执行动作。

### 5. 截图、焦点和生命周期

引导层必须在截图前完成捕获排除，截图完成后再恢复显示状态。截图保护失败时不把引导层当作真实桌面内容回传给模型。引导层的显示状态和 `ComputerObservation` 的 `foreground` 状态分开维护，不能把引导层误报成用户目标应用。

desktop main 负责唯一的场景生命周期：同一显示器同一时刻只有一个活动场景，新的动作反馈替换或更新旧场景，过期元素由主进程清理。renderer 崩溃或 IPC 断开时，主进程销毁窗口并清空场景。

## 影响表面

- 新增 `computer-overlay` 窗口角色、透明渲染页面和受限 preload API。
- 新增共享 `ComputerOverlayScene`、`ComputerOverlayElement` 和场景生命周期命令。
- `computerService` 增加动作反馈事件出口，但继续保持唯一的输入执行路径。
- `windowSurfaceRegistry` 和捕获保护增加引导层策略与自动化测试。
- 后台模式新增桌面设置和快捷键状态，不修改会话 transcript 和历史数据库。

## 曾考虑的替代方案

- **直接在截图上画圈后把标注图发给模型**：只能帮助模型理解自己的动作，用户在真实桌面上看不到引导，舍弃。
- **让主窗口或宠物窗口承担全屏蒙板**：会把对话布局、宠物生命周期和桌面引导耦合，且无法清晰区分鼠标穿透与普通交互，舍弃，新增专用窗口角色。
- **让 Agent renderer 直接控制 BrowserWindow 或发送任意 SVG/HTML**：突破 Agent/desktop 边界并扩大注入面，舍弃，场景由 shared schema 冻结，desktop main 唯一写入。
- **用持续视频流驱动后台助手**：会引入实时模型、背压、预算和隐私提示，当前工具式观察已经满足第一阶段，另立实时模式提案。

## 验收标准

- 可观察结果：
  - AI 执行动作时，当前显示器目标位置出现光圈或轨迹，动作完成后按 TTL 消失。
  - 引导层不抢焦点、不拦截鼠标和键盘，真实点击仍由 `computerService` 执行。
  - `computer.observe` 返回的截图不包含引导层，且 `foreground` 不被引导层改变。
  - 圈选、区域框、路径和标签都使用与 `ComputerAct` 相同的 `0~1000` 坐标。
  - AI 操作期间不弹出完整主对话面板，现有快捷键可以恢复，动作结束和 Agent 断开会清理引导层。
- 自动化验证：
  - shared schema 覆盖元素白名单、数量、路径点、文本长度、TTL 和显示器字段。
  - desktop main 覆盖场景替换、过期清理、取消清理、窗口销毁和 IPC 来源校验。
  - 窗口注册测试覆盖非激活、置顶、鼠标穿透和捕获保护策略。
  - renderer 测试覆盖坐标映射、元素渲染和非法场景拒绝。
- 需要的实机验证：
  - Windows 11 当前显示器和混合 DPI 下，光圈与真实点击位置重合。
  - Edge、全屏窗口、任务栏和 UWP 窗口前方操作时，引导层不抢焦点。
  - 快速连续动作、取消、截图保护切换和应用退出不残留蒙板或按键状态。

## 风险

- 某些全屏独占应用或系统安全界面可能覆盖透明置顶窗口，首期按系统能力报告不可见，不伪造引导已显示。
- 捕获保护在不同 Windows 版本和捕获 API 上可能有差异，保护失败时必须优先保证截图不把错误标记回传给模型。
- 引导动画会增加视觉注意力和窗口合成开销，默认使用低频、短 TTL 的动画，不做持续高帧率绘制。
- AI 操作期间用户可能看不到模型上下文，错误提示必须能独立说明动作失败和恢复入口。

