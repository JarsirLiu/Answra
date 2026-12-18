# Note：按需桌面标注与透明引导层

状态：已实施

## 问题

桌面操控工具能观察当前显示器并执行鼠标、键盘动作，但需要一个独立入口让模型在真实桌面上标记区域、画箭头或路径并显示短提示。用户要求标注由模型主动选择，不能把普通 `ComputerAct` 变成持续动画，也不能遮挡或接管用户输入。

## 涉及范围

- 共享契约：`packages/shared/src/schema/computer.ts`、`packages/shared/src/channels/computerGuide.ts`、`packages/shared/src/bridge.ts`
- Agent：`apps/agent/src/computer/tools/guide.ts`、computer tool 注册与通用 profile 授权
- Desktop main：`apps/desktop/src/main/computer/computerOverlay.ts`、`computerService.ts`、`windowSurfaceRegistry.ts`、Windows `userActivityMonitor.ts`
- Preload / renderer：独立 `computerGuide` preload 和 `packages/ui/src/computer/ComputerGuideOverlayApp.tsx`
- UI/进程/协议/持久化表面：main 只推送受 schema 校验的临时标注场景；专用 preload 只暴露场景订阅；Canvas renderer 不持有输入 API；不新增数据库、transcript 或持久化状态。
- 相关 Note：[桌面操控执行底座](../../proposed/architecture/2026-12-17-reusable-computer-use-foundation.md)、[对话作为超级入口与桌面操控](../../proposed/feature/2026-12-17-conversation-super-entry-desktop-control.md)、[桌面操控截图坐标网格](../bug-fix/2026-12-17-computer-use-coordinate-grid.md)

## 决定

增加独立的 `ComputerGuide` 工具。它只提交有限图形 DTO，不能移动鼠标、点击、输入、启动应用或提交任意 HTML/CSS/JavaScript。空 `elements` 立即清除场景，缺省 TTL 为 5 秒，上限为 30 秒。

支持 `circle`、`rect`、`arrow`、`path` 和 `label`。位置沿用 `ComputerAct` 当前显示器的 0~1000 归一化坐标和 `displayId`。颜色使用受限枚举。模型未调用 `ComputerGuide` 时不创建或显示蒙板。`ComputerAct`、`ComputerObserve` 和 `ComputerApp` 不自动生成轨迹或光圈。

Desktop main 按需创建透明、不可聚焦、鼠标穿透的 `computer-overlay` 窗口，并通过 Electron `windowSurfaceRegistry` 统一准备窗口和置顶策略。窗口始终启用 capture protection。若捕获保护、输入监听或窗口显示策略失败，引导不显示并向 Agent 返回失败结果。

窗口使用 `packages/ui` Canvas renderer 和独立最小权限 preload。main 到 renderer 的场景通过 `ComputerGuideChannels.SceneChanged` 单向推送，preload 校验 shared schema，只暴露 `onSceneChanged`。renderer 不含 Electron、Node 或桌面输入能力。Canvas 使用圆角线帽、平滑路径、柔和光晕、等比例圆形和带边框的深色标签卡片，避免标注退化成调试线条。

Windows 引导场景存在期间安装低层鼠标和键盘 hook。hook 只报告物理用户的鼠标移动、按钮、滚轮和按键按下事件，忽略 `SendInput` 标记的合成事件，不读取键值或输入文本，不阻断事件。收到真实用户输入后立即清除场景并隐藏蒙板。hook 安装失败时按 fail-closed 处理，hook 释放失败时保留回调并阻止后续显示，避免原生回调悬空或出现无法清理的显示状态。

## 影响表面

- 通用聊天 profile 授权新增 `computer.guide`，Agent worker 仍只通过既有 `computer-execute` 窄帧调用 main。
- `computerExecuteCommandSchema` 与 result schema 增加 guide 场景和白名单图形原语。
- `windowSurfaceRegistry` 新增 `computer-overlay`，capture protection 固定为 always，表面策略非激活、不加入持续置顶守护。
- Electron build 增加独立 `computerGuide.cjs` preload 产物。
- 不增加后台操控配置，不修改完整主窗口的现有生命周期，也不改变多显示器策略。

## 曾考虑的替代方案

- **由每个 `ComputerAct` 自动显示轨迹或点击光圈**：会把用户明确要求独立选择的标注变成每次操作的默认干扰，舍弃。
- **把 SVG/HTML 或 `executeJavaScript` 场景字符串直接传给 renderer**：扩大模型输入面并绕过类型化 IPC 边界，舍弃，使用 shared schema、单向频道和 Canvas 白名单渲染。
- **用 25ms 轮询光标并扫描全部虚拟键码检测用户接管**：对主进程产生持续负载且无法捕获滚轮，舍弃，采用仅在标注显示期间安装的 Windows 低层输入 hook。
- **使用独立或复用完整 `window.answra` preload**：会给只负责绘图的窗口暴露大量无关桌面 API，舍弃，使用只读场景订阅的最小权限 preload。

## 后果与防回退

蒙板只在 `ComputerGuide` 场景存在时出现，动作完成、显式清空、TTL 到期、真实鼠标/键盘操作、Agent 断开或应用退出都会清理。用户输入检测通过 Windows 原生 hook 只识别事件类别，不读取键盘内容；`LLMHF_INJECTED` / `LLKHF_INJECTED` 标记用于避免 computer service 自己的 SendInput 清除模型标注。

引导层不属于真实桌面截图，capture protection 失败时 fail-closed。Windows 11 当前显示器、DPI、hook 注入标志和 capture protection 的系统实测尚未完成，完成实机验收前不得宣称这些平台行为已获实测证明。

后续新增图形必须同时更新 shared schema、Agent JSON Schema、Canvas renderer 和往返测试。不得让 ComputerAct 自动写入场景，也不得向 renderer 暴露任意脚本或输入能力。

## 验证

- shared ComputerGuide schema 测试通过，覆盖合法图形、边界和非法输入。
- Agent computer 工具测试通过，覆盖 profile 授权、结构化命令、无截图副作用和工具参数校验。
- Desktop computer 测试通过，覆盖显示器解析、清空、取消、窗口策略拒绝、TTL、用户接管和 hook 释放。
- UI 测试通过，覆盖 normalized 坐标绘制和清空场景。
- UI 测试通过，覆盖 normalized 坐标绘制、平滑路径、等比例圆形、标签卡片和清空场景。
- shared、Agent、UI、desktop 类型检查通过；Electron full profile 构建生成 `out/preload/computerGuide.cjs`。
- Windows Koffi 低层输入 hook 的回调指针注册已修复，并在本机真实安装、释放 hook 验证通过。
- `pnpm verify` 的全仓测试和后续架构门禁仍在本次验证中，Windows 11 真机验收待完成。

