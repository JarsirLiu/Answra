# Note：悬浮条拖动越出工作区后无法触达

状态：已实施

## 问题

桌面端悬浮条（主窗口）可以用标题区域拖动到任意位置。把它拖到 Windows 底部任务栏下面后，任务栏始终位于窗口之上，悬浮条被完全遮住，用户既看不到也无法点击，只能重启应用。macOS 上 Dock 和顶部菜单栏、显示器拔插后的工作区变化也会产生同类“窗口跑到保留区域或屏幕外”的风险。

## 根因

主窗口通过渲染层的 `-webkit-app-region: drag` 走原生窗口拖动，主进程只监听 `resize` 等内容尺寸事件，并在 `resizeToContent` 时按工作区夹取，没有任何监听原生 `move` 事件的逻辑。拖动本身完全由操作系统完成，不会参考 `workArea`，因此窗口可以停在任务栏/ Dock 覆盖的区域甚至屏幕外。

独立回复窗口与声明式浮窗此前已经在 `move` 事件中调用 `clampWindowBoundsToWorkArea`，只有主悬浮条遗漏了这条策略。

## 涉及范围

- 代码/模块：`apps/desktop/src/main/mainWindowController.ts`、`apps/desktop/src/main/windowLayout.ts`
- UI/进程/协议/持久化表面：Electron 主进程管理的主悬浮条窗口位置；不新增 IPC 频道，不改变渲染层拖动方式。
- 相关 Note：[回复条拖动位置稳定性](./2026-10-12-reply-bar-drag-position.md)、[主窗口与隐身边界](../architecture/2026-10-11-main-window-and-stealth-boundaries.md)

## 决定

主窗口在原生 `move` 事件中，用指针所在显示器（`getDisplayNearestPoint(getCursorScreenPoint())`）的 `workArea`，以既有 `clampWindowBoundsToWorkArea` 夹取完整的窗口矩形；位置被改动时立即 `setPosition(..., false)`，不激活窗口。

同时监听 `screen` 的 `display-metrics-changed` 与 `display-removed`：任务栏高度/位置变化、Dock 变化或显示器被拔掉导致工作区缩小或消失时，按窗口当前 bounds 匹配的显示器重新夹取；窗口关闭时移除这两个监听。

约束：

- 拖动中的目标显示器取指针所在显示器，而不是窗口最大重叠的显示器；否则跨屏拖动时窗口会先被“离开中”的显示器夹住，在屏幕接缝处反复回弹。
- 工作区夹取以操作系统 `workArea` 为准，不是整块显示器 `bounds`，因此任务栏、Dock、菜单栏等保留区域不会被窗口覆盖。
- 主窗口不使用“只在拖动结束后夹取”的策略；拖动过程中越界即夹回，避免松手前窗口已经脱离可见区域。
- macOS 窗口没有额外特殊分支：`workArea` 已排除菜单栏与 Dock，`type: "panel"`、跨 Space 展示等既有策略不变。

## 修复

- `mainWindowController` 新增 `keepInsideWorkArea`，在窗口 `move` 时夹取位置。
- 主窗口创建时注册 `screen` 的工作区变化监听，`closed` 时成对移除。
- `resizeToContent` 的既有尺寸夹取保持不变，两处共用同一套工作区几何函数。

## 曾考虑的替代方案

- **只在拖动结束后夹取：** 舍弃；与回复窗口 Note 的判断一致，Electron 的“移动结束”事件跨平台语义不一致（macOS 上 `moved` 是 `move` 的别名），且拖动过程中窗口已经可能在屏幕外。
- **改用渲染层指针事件与 IPC 手动移动窗口：** 舍弃；会新增 IPC 契约、替换现有原生拖动体验，并放大主窗口“不可聚焦”下的输入处理复杂度，成本远高于在既有 `move` 事件上夹取。
- **夹取到整块显示器 `bounds`：** 舍弃；任务栏/Dock 仍会遮住窗口，不能解决本例。
- **只在启动时居中一次：** 舍弃；问题发生在用户拖动之后，启动定位本来就在工作区内。

## 后果与防回退

- 悬浮条不能贴到任务栏、Dock 或菜单栏上；这是有意的代价，换来任何拖动状态下都保持可见可点。
- 拖动时跟随指针所在显示器；显示器变化导致的被动夹取使用 `getDisplayMatching` 与窗口重叠面积最大的显示器。
- 任务栏设置为自动隐藏时，`workArea` 通常等于整块屏幕，悬浮条仍可能停在任务栏弹出位置；任务栏再次隐藏后即可操作，不视为缺陷。
- 后续任何可拖动的主进程窗口都必须监听 `move` 并夹取到 `workArea`，不能依赖原生拖动的隐式边界。
- 渲染层不使用 `vh`/`vw` 自行复制工作区约束；窗口几何归属仍在主进程 `mainWindowController` 与 `windowLayout`。

## 验证

- 自动化：`apps/desktop/test/mainWindowController.test.ts` 覆盖拖到任务栏下方（y 越界）、右侧/顶部越界、工作区内不动、跨显示器拖动按指针显示器夹取、工作区缩小后重新夹取、关闭后移除 display 监听；`apps/desktop/test/windowLayout.test.ts` 覆盖 `clampWindowBoundsToWorkArea` 几何。
- 已运行：`pnpm --filter @answra/desktop exec vitest run test/mainWindowController.test.ts test/windowLayout.test.ts`（20 项通过）、`pnpm --filter @answra/desktop typecheck`、Biome 检查变更文件。
- 需要实机验证：Windows 11 底部任务栏、任务栏换到侧边、拔插外接显示器后拖动悬浮条；macOS 底部 Dock、顶部菜单栏与多 Space 场景。
