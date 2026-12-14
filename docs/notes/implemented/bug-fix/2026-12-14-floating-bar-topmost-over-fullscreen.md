# Note：悬浮条在全屏/最大化应用前丢失置顶

状态：已实施

## 问题

在安防监控客户端这类最大化/全屏应用前使用悬浮条时，关闭对话面板（窗口从面板高度缩回导航条高度）之后悬浮条落到对方窗口后面，必须点一次托盘图标才能重新浮到最前。用户预期是「永久置顶」：只要悬浮条可见，就一直压在其它窗口之上。

## 涉及范围

- 代码/模块：`apps/desktop/src/main/windowSurfaceRegistry.ts`（置顶层级与置顶守护）、`apps/desktop/test/windowSurfaceRegistry.test.ts`
- UI/进程/协议/持久化表面：无新增 IPC、无设置项、无存储变化；只改 main 进程对 `BrowserWindow` 的原生窗口调用
- 相关 Note：[安装包功能裁切与发布 Profile](../architecture/2026-11-01-answer-only-release-profile.md)、[窗口表面生命周期](../architecture/2026-10-14-window-surface-lifecycle.md)

## 根因

置顶原来只是一次性动作：注册、`show`、`restore` 和隐身切换时调用一次 `setAlwaysOnTop(true, "floating")`，之后不再维护。Windows 没有「永久置顶」标志，`alwaysOnTop` 只表示窗口属于 topmost 组；组内先后由最后一次激活/`SetWindowPos` 决定，其它应用（尤其是全屏监控客户端）把自己抬到最前时就会盖住悬浮条。

叠加的平台细节：Electron 在 Windows 上把 `floating` 视为「任务栏之下」的档位，`native_window_views.cc` 的 `MoveBehindTaskBarIfNeeded` 会在 `setAlwaysOnTop` 和每次窗口激活后把窗口移到 `Shell_TrayWnd` 之下。全屏/最大化应用可能位于这条线之上，于是激活一次悬浮条反而又把它压回任务栏下方。

## 决定

**Windows 上把浮层角色的置顶档位提升到 `screen-saver`。** 这是 Electron 文档里唯一留在任务栏之上的档位，也是本仓库截图选区浮层已经在用的档位（它会覆盖任意应用）。macOS 保持 `floating`：主窗口是 `type: "panel"`，已经能跨 Space 与原生全屏，抬到 `screen-saver` 会连菜单栏一起盖住。

**置顶从一次性动作改成持续约束。** `windowSurfaceRegistry` 在 Windows 上注册后启动一个 1 秒间隔的置顶守护：对每个「可见 + 角色参与守护」的窗口，topmost 样式丢失时先补回 `setAlwaysOnTop(true, level)`，然后 `moveTop()` 把窗口抬回 topmost 组最前。`moveTop` 不激活窗口，不抢用户正在输入的焦点。内容尺寸变化（打开/关闭面板）时立即抬高一次，不必等下一个 tick。

**选择浮层不参与守护。** `selection-overlay` 在 `show` 时有意跳过样式重放，靠自己的 `showInactive + moveTop` 序列排 z-order；每秒的额外抬高会打断这段序列，因此用策略字段 `topmostKeeper` 显式排除。浏览器窗口本来就 `alwaysOnTop: false`，同样不参与。

## 修复

- `SURFACE_POLICIES` 新增 `topmostKeeper`；`main`、`reply-bar`、`surface`、`pet` 参与，`selection-overlay` 与 `browser` 不参与。
- 新增 `topmostLevel()`：Windows 下把 `floating` 映射为 `screen-saver`，其余档位与 macOS 原样透传。
- 新增 `nudgeTopmost()` 与 1 秒间隔的 `startTopmostKeeper()`；注册时启动，注册表清空时停止，定时器 `unref()` 不阻塞退出。
- `show` 与 `resize` 事件在应用策略后立即 `nudgeTopmost()`。

## 曾考虑的替代方案

- **只把档位提到 `screen-saver`，不做守护：** 舍弃。档位只决定「在任务栏之上还是之下」，另一个同样 topmost 的应用再次被激活时仍可能排到前面，用户仍会看到偶发丢失。
- **只做 1 秒守护，保留 `floating`：** 舍弃。守护会把窗口抬到 topmost 组最前，但每次激活又会被 Electron 的 `MoveBehindTaskBarIfNeeded` 压回任务栏之下，形成「抬上去又被压下来」的抖动。
- **无条件定时调用 `setAlwaysOnTop(true, level)` 而不看 `isAlwaysOnTop()`：** 舍弃。Electron 对已 topmost 的窗口可能直接短路，无法保证抬高效果；改为「样式丢失才补回 + `moveTop` 抬高」，语义更准确。
- **用 `setAlwaysOnTop(false)` → `true` 强制抬高：** 舍弃。窗口会短暂退出 topmost 组，产生可见闪烁，还会让其它 topmost 窗口一起失去置顶。
- **在渲染层轮询或给用户一个「重新置顶」按钮：** 舍弃。窗口层级是原生窗口职责，推给渲染层会把平台语义放进 UI，也没有解决根因。

## 后果与防回退

- Windows 上悬浮条会位于任务栏之上：被拖到任务栏区域时会盖住任务栏。这是 `screen-saver` 档位的直接后果，属于「始终可见」的产品取舍。
- 置顶守护只在窗口可见时生效（`nudgeTopmost` 检查 `isVisible()`），隐藏窗口不会被无故抬高；macOS 不启动定时器。
- `selection-overlay` 不得加入 `topmostKeeper`；加入会与它的 `showInactive + moveTop` 序列冲突，导致截图选区闪烁或被盖住。
- 置顶守护不得改为激活窗口（`focus()` / `show()`）来抬高，否则会抢走用户正在输入的焦点。
- 若将来新增浮层角色，默认不参与守护，必须显式写 `topmostKeeper: true` 并说明与捕获保护、非激活策略的组合。

## 验证

- `apps/desktop/test/windowSurfaceRegistry.test.ts`：Windows 主窗口使用 `screen-saver` 档；macOS 保持 `floating`；可见窗口在 1 秒后 `moveTop`、topmost 样式丢失时补回 `setAlwaysOnTop`；隐藏后不再抬高；选择浮层不参与守护；`resize` 立即抬高。
- 命令：`pnpm --filter @answra/desktop test -- windowSurfaceRegistry`。
- 待实机：安装 0.1.4 完整版，在最大化/全屏的监控客户端前关闭对话面板，确认悬浮条不再落到后面；同时确认托盘、隐身、截图选区与桌宠层级无回归。
