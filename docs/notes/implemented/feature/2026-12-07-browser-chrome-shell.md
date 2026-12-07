# Note：内置浏览器改用隐藏标题栏 + 可测量 chrome 高度

状态：已实施

## 问题

内置浏览器此前是「原生标题栏 + 固定两行 DOM chrome」：

1. **不像浏览器。** 标签条被系统标题栏压在下面，无法像 Chrome 一样把标签顶到窗口顶部。
2. **chrome 高度写死。** `BROWSER_CHROME_HEIGHT = 88` 同时被 DOM 与 `WebContentsView` 的 bounds 使用；只要工具栏/标签条改高、或以后加查找条/下载栏，原生页面就会盖住 DOM 或留出空白。
3. **尺寸比例偏小。** 工具栏 48px、地址栏 32px、标签 22px 按钮，整体比 Chrome 更「工具条」而不是浏览器。
4. **主题不同步。** 没有原生窗口控件，也没有把主题色同步给系统绘制的控件。

## 涉及范围

- `apps/desktop/src/main/browser/window/browserWindowController.ts`：`titleBarStyle` / `titleBarOverlay`、`setChromeInsets`、`setTitleBarTheme`。
- `apps/desktop/src/main/browser/session/browserSession.ts`：chrome insets 与原生 view bounds、标签 spinner 收尾、主页搜索开新标签；标签事件/挂载/工具命令已拆到同目录 `tabEntry.ts` / `viewMount.ts` / `toolCommands.ts` / `sessionState.ts`。
- `apps/desktop/src/main/browser/session/newTabPage.ts`：主页搜索改为 `window.open` 开新标签；新标签页按 `data:text/html` 前缀识别，不比对完整 URL。
- `apps/desktop/src/main/browser/ipc/browserIpc.ts`、`apps/desktop/src/main/window.ts`：新通道与端口。
- `packages/shared/src/channels/browser.ts`、`bridge.ts`、`index.ts`：`BrowserChromeInsets`、`BrowserTitleBarTheme`、`Layout` / `TitleBarTheme` 频道与桥方法。
- `apps/desktop/src/preload/index.ts`、`answer.ts`：暴露新桥方法。
- `packages/ui/src/surfaces/BrowserWindowApp.tsx`、`BrowserWindow.css`、`packages/ui/src/styles/tokens.css`：Chrome 比例、拖拽区、测量上报、主题同步。
- 测试：`apps/desktop/test/browserSession.test.ts`、`browserWindowController.test.ts`、`browserIpc.test.ts`、`packages/ui/test/BrowserWindowApp.test.tsx`。
- 相关 Note：
  - [内置浏览器产品化差距与分阶段方案](../../proposed/feature/2026-12-07-built-in-browser-product-upgrade.md)
  - [浏览器外壳与搜索](./2026-11-29-browser-chrome-and-search.md)
  - [拆分浏览器会话并收敛 chrome 侧状态来源](../simplification/2026-12-07-browser-session-split-and-chrome-state-sources.md)

## 决定

- Windows/Linux 使用 `titleBarStyle: "hidden"` + `titleBarOverlay`，保留系统最小化/最大化/关闭；macOS 使用 `hiddenInset`。
- 标签条成为窗口拖拽区；标签、标签按钮、新建按钮、工具栏全部 `no-drag`。
- 右侧让出原生控件宽度：`padding-right: calc(... 100vw - env(titlebar-area-x) - env(titlebar-area-width))`；env 不可用时回退 0。
- DOM 用 `ResizeObserver` 测量 chrome 实际高度，经 `BrowserChannels.Layout` 上报；主进程 `setChromeInsets` 后按 `top/bottom/left/right` 设置原生 view bounds。固定常量只作为首帧默认值。
- 渲染器读取 `--panel` / `--ink` 的计算色，去掉 alpha 后经 `TitleBarTheme` 同步给 `setTitleBarOverlay`；主题变化由 `MutationObserver` 监听 `data-theme` / 内联 style。
- 视觉向 Chrome 靠拢：标签条 40、工具栏 40、标签 34（最小 52 / 最大 240）、地址栏 32；尺寸集中到 `--browser-*` 令牌，组件不写 px。
- 关闭按钮只在 hover / 活动标签出现；活动标签与工具栏同为纸色。
- 标签 spinner 只在主框架导航（`did-start-navigation` 且 `isMainFrame && !isInPlace`）时点亮，由 `did-stop-loading` 收尾。子框架/子资源加载不改变 spinner，也不会清掉上一次失败的错误；成功/失败仍由 `did-finish-load` / `did-fail-load` 判定。`did-stop-loading` 只收 spinner，避免失败页刚报错就被停止事件清掉错误。
- 新标签页的主页搜索用 `window.open(..., "_blank")`，由 `setWindowOpenHandler` 转成新标签；搜索端点复用 shared 的 `BROWSER_SEARCH_BASE_URL`，表单不再保留原生 `action`，否则会有一只「原地跳转」的备用路径。地址栏搜索同样开新标签，直接输入网址仍在当前标签导航。
- 标签 favicon 的失败状态按 URL 记录，而不是一个布尔值：换站点或换图标后会重新尝试，上一张坏图不会把该标签永久锁成地球占位。
- 页签条整体纵向居中，`+` 与系统窗口控件共用中线；标签容器 `align-self: stretch`，标签自身仍贴底。
- 标签滚动容器不再整体 `no-drag`：标签之间的空白区域参与窗口拖拽，只有标签、标签按钮、新建按钮是 `no-drag`。此前容器整块 `no-drag` 覆盖了页签条大部分宽度，导致窗口几乎无处可拖。

## 影响表面

- **UI：** 浏览器窗口顶部改为隐藏标题栏；标签条顶到窗口顶部；标签/工具栏比例、hover、关闭按钮显隐、地址栏胶囊更新；右侧为系统窗口控件让位。
- **进程/IPC：** 新增 `BrowserChannels.Layout` 与 `BrowserChannels.TitleBarTheme`，二者只接受浏览器窗口 sender；preload 增加 `setBrowserChromeInsets` / `setBrowserTitleBarTheme`。
- **共享契约：** `BrowserChromeInsets`、`BrowserTitleBarTheme` 进入 `packages/shared`；`BROWSER_TOOLBAR_HEIGHT` 从 48 改为 40。
- **持久化：** 无。窗口尺寸、chrome 高度、主题色都不落盘。
- **安全边界：** 不引入自绘窗口控件、不放宽证书/协议校验；颜色只在 IPC 边界按白名单校验，controller 信任已收窄的类型，不再二次判断。

## 曾考虑的替代方案

- **保留原生标题栏，只调内部样式：** 舍弃。标签条永远低一截，无法解决「不像浏览器」的首要问题。
- **`frame: false` 自绘窗口按钮：** 舍弃。会丢失 Windows 11 的 Snap Layout / 系统菜单与高对比度适配，维护成本高。
- **继续用固定 `BROWSER_CHROME_HEIGHT`：** 舍弃。查找条、下载栏、权限提示、侧边栏都需要动态高度，写死常量会让后续每一步都改常量并重新对齐。
- **让主进程读设计令牌计算颜色：** 舍弃。主题在渲染器合成（变色龙、用户选色、fade），主进程无法得到最终值；由渲染器上报计算色是唯一可靠来源。
- **在 DOM 里自绘窗口控件以精确对齐：** 舍弃。原生控件涉及系统行为，自绘只能做到外观相似。

## 后果与防回退

- 正面：标签条顶到窗口顶部，比例接近 Chrome；chrome 高度由 DOM 决定，后续加查找条/下载栏不需要改原生常量；主题切换时窗口控件颜色同步。
- 代价：`--browser-tabstrip-h` / `--browser-toolbar-h` 必须与 shared 的 `BROWSER_TABSTRIP_HEIGHT` / `BROWSER_TOOLBAR_HEIGHT` 保持一致；否则首帧 inset 会短暂错位（渲染器上报后自动纠正）。
- 防回退：
  - 不得把 `WebContentsView` 的 y 坐标重新写死为 `BROWSER_CHROME_HEIGHT`；必须走 `setChromeInsets`。
  - 浏览器窗口的上行命令（含 `Layout` / `TitleBarTheme`）统一先 `ensureControllers()` 再分发，不得用 `browserController?.` 静默跳过，避免与其它命令形成两套生命周期语义。
  - 新增 chrome 行时只需改 DOM 布局，测量会自动上报；不得新增第二套“chrome 高度常量”。
  - 拖拽区内任何可点击元素必须 `no-drag`，否则按钮会失效；但不得给覆盖整条页签的滚动容器设置 `no-drag`，否则空白区也无法拖动窗口。
  - 不得在主进程解析主题令牌；颜色只接受渲染器上报的计算色，并只在 IPC 边界经过颜色格式白名单；controller 不得再复制一份颜色正则重复校验。
  - `--browser-tabstrip-h` / `--browser-toolbar-h` 与 `BROWSER_TABSTRIP_HEIGHT` / `BROWSER_TOOLBAR_HEIGHT` 的一致性由 `packages/ui/test/browserChromeMetrics.test.ts` 锁死；改任一侧必须同时改另一侧。
  - 不得用 `frame: false` 替代 `titleBarOverlay`，除非同时接受丢失系统窗口行为。
  - 标签 spinner 只能由主框架导航点亮（`did-start-navigation` 且 `isMainFrame && !isInPlace`），由 `did-stop-loading` 收尾；不得用 `did-start-loading` 驱动，否则子框架加载会重亮 spinner。`did-stop-loading` 不得清空 `error`。
  - 新标签页搜索必须走 `window.open`，不能保留原生 `<form action>`，否则会原地替换掉新标签页。
  - 新标签页识别必须按 `data:text/html` 前缀判断，不得改回完整 data URL 全等比较（Chromium 会重新序列化）。
  - `Fullscreen` invoke 只回报 `{ blocked }`；全屏事实只能来自 `enter/leave-full-screen` 事件推送的 `State`，不得在 `setFullScreen()` 后同步读 `isFullScreen()` 回填。

## 验证

- `pnpm --filter @answra/desktop exec vitest run test/browserSession.test.ts test/browserWindowController.test.ts test/browserIpc.test.ts test/newTabPage.test.ts test/preloadAnswerBrowserBridge.test.ts`：48 个测试通过。
  - chrome insets 改变原生 view 的 x/y/宽/高；NaN/负数被归一为 0。
  - 窗口使用 `titleBarStyle: hidden` 与 `titleBarOverlay`，主题颜色原样转发。
  - 非法颜色只在 IPC 边界被拒绝；只有浏览器窗口能上报 layout / titlebar theme。
  - 全屏 invoke 只返回 `{ blocked }`，`State` 仍携带窗口真实全屏事实。
  - 主框架导航才点亮标签 spinner；子框架开始/停止不改变加载态，也不清掉导航错误。
  - 新标签页搜索走 `window.open` 与 shared 搜索端点，不再有原生表单 `action`；重新序列化的 data URL 显示为空地址。
- `pnpm --filter @answra/ui exec vitest run test/BrowserWindowApp.test.tsx test/browserChromeMetrics.test.ts`：23 个测试通过，包含 chrome 测量上报、标题栏主题上报（去 alpha）、标签加载 spinner、换站点后重试 favicon、地址草稿不被 URL 变化覆盖、锁图标跟随已提交 URL，以及令牌高度与 shared 常量一致。
- `pnpm --filter @answra/shared typecheck`、`pnpm --filter @answra/ui typecheck`、`pnpm --filter @answra/desktop typecheck`：通过。
- `pnpm tokens:check`：通过。
- 实机仍需确认：Windows 11 下标签条可拖动、系统窗口按钮位置正确、浅色/深色主题切换时标题栏颜色跟随、Agent 截图/点击不受 chrome 高度变化影响。
