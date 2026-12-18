# Note：ComputerUse 纯屏幕操作与坐标一致性

状态：已实施

## 问题

ComputerUse 原观察契约混合了整屏坐标与旧归一化说明，同时把 `foreground`、`activeWindow`、窗口枚举和切换建议交给模型。Answra 自身界面还被描述成可能拦截输入的外部窗口，导致模型绕去 Search、任务栏或窗口切换。截图缩放本身不是偏移来源，模型看到的截图像素与物理屏幕像素需要由服务端按图像帧尺寸映射。

## 涉及范围

- `packages/shared/src/schema/computer.ts`：屏幕观察 DTO、显示器边界和输入命令契约。
- `apps/agent/src/computer/tools/`：模型可见工具参数、说明和观察格式。
- `apps/desktop/src/main/computer/`：纯屏幕捕获、输入映射、显示器选择和平台原语。
- `apps/desktop/resources/skills/` 与 `packages/skills/`：移除内置 BrowserSkill 内容及其构建产物。

## 决定

ComputerUse 只观察完整屏幕，并通过屏幕坐标直接注入输入。模型可见接口不包含窗口枚举或活动窗口数据。窗口查询模块 `windowQuery`、窗口身份登记 `windowIdentity`、共享窗口 DTO 和平台适配器的窗口枚举端口均已移除。ComputerApp 只启动进程，随后观察当前主显示器，不等待或寻找新窗口。

Answra 的可见界面是屏幕内容的一部分。Windows 捕获保留 Answra 可见窗口，观察格式不再提示隐藏或拦截。鼠标、滚轮和 ComputerGuide 统一使用最新完整截图中的像素坐标，0,0 位于截图左上角。服务按两端最后像素中心映射到物理屏幕：`screenX = bounds.x + pixelX × (bounds.width - 1) / (screenshot.width - 1)`，Y 轴同理。模型直接照抄截图像素，映射公式只用于解释并由 desktop 执行。截图在模型可见像素空间绘制每 100px 一格的淡网格，不再绘制 0–1000 归一化网格。

单显示器/未指定显示器时选择系统主显示器。`ComputerObserve(region)` 只返回补充裁剪图，格式明确坐标仍取自保留的完整屏幕帧。Answra 窗口不隐藏、不让位、不由 ComputerUse 自动切换。

## 移除内容

- 移除 `listWindows` 工具参数及其跨进程字段。
- 移除模型观察中的 `foreground`、`activeWindow`、窗口列表、任务栏切换建议与 Answra 拦截提示。
- 移除 ComputerUse 原生窗口枚举、进程归因和窗口身份模块，保留与输入、屏幕捕获和引导层相关的原生能力。
- 把截图网格改为模型收到的截图像素空间每 100px 一格，避免网格间隔与压缩后的截图尺寸分离。
- 移除 Tencent BrowserSkill 的内置内容、desktop 资源副本、skill 专项测试，以及工具说明中对该 skill 的引导。当前已检查的用户级 `.codex/skills` 和 `.agents/skills` 目录没有该 skill 副本。

## 曾考虑的替代方案

- **保留窗口枚举但不在提示词中提及：** 舍弃。窗口状态字段会继续进入模型结果，模型仍可能依据它们推断切换行为。纯屏幕输入不需要窗口枚举。
- **让执行器把目标窗口置前或按前台变化中止：** 舍弃。ComputerUse 没有目标窗口概念，激活会改变用户桌面状态并制造另一套窗口身份契约。
- **要求模型输出 0–1000 归一化坐标：** 舍弃。截图中的原始像素可直接读取，额外换算增加误差。服务端统一完成缩放与物理坐标映射。

## 重新引入条件

只有出现无法提供完整屏幕截图像素尺寸的新观察来源，或平台不能将截图像素映射到其显示器边界时，才重新评估不同坐标契约。窗口枚举和窗口激活不属于解决坐标问题的方案。

## 后果与防回退

`type` 与 `key` 按操作系统当前键盘焦点发送，这是键盘输入的系统语义。工具不根据窗口标题或身份寻找焦点，也不提供窗口切换能力。需要操作的内容必须在完整屏幕可见，动作按截图位置执行。多显示器选择仍限当前首期主显示器，单显示器支持完整，其他显示器选择另行设计。

后续不要把窗口枚举、活动窗口或自动激活重新加进 ComputerUse DTO、工具描述或执行前置条件。完整屏幕帧按捕获源尺寸提供，不能为固定长边预算缩小后再要求模型定位。截图与物理显示器尺寸一致时，模型输出坐标必须一对一对应输入像素。

## 验证

- `pnpm verify` 全量门禁通过，包含全包 TypeScript 检查、所有 workspace 测试、发布 Profile、架构与设计令牌检查。
- computer schema、Agent ComputerUse 与浏览器路由测试、desktop computer service、截图像素映射、Windows 纯函数测试通过。
- Windows 11 完整桌面实机坐标验收仍待执行，本次没有声称已通过系统实测。
