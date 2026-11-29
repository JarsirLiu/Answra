# Note：悬浮条新增「打开浏览器」入口

状态：已实施

## 问题

浏览器浮窗切片 1/2 只留了一个主进程全局快捷键（`Ctrl/Command+Shift+B`）作为入口，悬浮条上没有按钮。实机试用时用户第一反应是「在哪里打开」——快捷键既不可发现，也会被输入法、IDE 或其它常驻程序的全局热键抢占；快捷键注册失败时只打一行 `[browser] shortcut unavailable` 控制台日志，用户侧完全静默。

[总体提案](../../proposed/feature/2026-11-29-embedded-browser-panel.md) 当初把入口定为「首版只给快捷键，将来接悬浮条按钮时另立 Note」，本 Note 就是那次补入口的决策记录。

## 涉及范围

- 代码/模块：
  - `packages/ui/src/components/floating-bar/WorkspaceControls.tsx`：第三段新增「打开浏览器」图标按钮（`Globe`），仅在宿主提供 `onOpenBrowser` 时渲染。
  - `packages/ui/src/components/floating-bar/FloatingBar.tsx`：把 `onOpenBrowser` 透传到第三段。
  - `packages/ui/src/app/FloatingBarApp.tsx`：宿主有 `openBrowserWindow` 时才传入回调，浏览器预览与测试环境保持无按钮。
  - `packages/ui/test/WorkspaceControls.test.tsx`、`packages/ui/test/FloatingBarApp.navigation.test.tsx`：入口显隐与点击转发。
- 不触及：不新增 IPC 频道、不改 preload、不改 `@answra/agent` 核心、不改 worker 线协议；不新增快捷键，`Ctrl/Command+Shift+B` 保留为并行入口。

## 影响表面

- **用户行为**：悬浮条第三段（笔记本 | 浏览器 | 设置 | 关闭）多一个可点击入口，点击后打开或聚焦浏览器浮窗；窗口已打开时等同聚焦。
- **不触及**：浏览器仍是独立原生窗口，不是面板、不是 Agent 工具；不产生 tool-call 条目，不给 renderer 页面正文。
- **降级**：宿主未实现 `openBrowserWindow`（浏览器预览、单元测试的局部 mock bridge）时不渲染按钮，避免出现点了没反应的死入口。

## 决定

1. 入口放在悬浮条第三段，而不是模式功能段：浏览器跨「对话/答题/面试」三个模式通用，放进模式功能段会让它在切换模式时消失，语义上也不属于某个模式的专属动作。
2. 位置在「笔记本」之后、「设置」之前：左侧是内容目的地（笔记本），中间是能力入口（浏览器），右侧是应用控制（设置/关闭），保持现有的「目的地 → 能力 → 控制」顺序。
3. 复用 `IconButton` 原语与 `utility-action` 样式，不新增按钮原语；图标用 `Globe`（lucide），`label="打开浏览器"` 同时作为可访问名称。
4. 显隐由「宿主是否提供能力」决定，而不是新增特性开关：主进程的快捷键与 IPC 本来就是无条件注册的，同一能力在两处用两套开关会不一致；没有 bridge 的预览环境由 `onOpenBrowser === undefined` 天然挡住。
5. 快捷键不删除：键盘熟练用户仍然可以用 `Ctrl/Command+Shift+B`，两种入口走同一个 `openBrowserWindow()`，不存在两套打开逻辑。

## 曾考虑的替代方案

- **只保留快捷键、不加入口**：舍弃。用户实测确实找不到，且快捷键注册失败时没有任何用户可见反馈；可发现性优先于「不占 renderer 功能位」的洁癖。
- **放进模式功能段（`FeatureActions`）**：舍弃。功能段随模式切换重建，浏览器会在换模式后消失；而且功能段语义是「当前模式的动作」，浏览器是跨模式窗口。
- **新增 `__ANSWRA_FEATURE_BROWSER__` 发布特性开关**：舍弃。需要改 `release-features.json`、两套 Profile 与打包审计脚本，收益只是多一层与本轮无关的裁剪；等浏览器真正按包裁剪时再统一加。
- **在「设置」面板里放浏览器开关**：舍弃。设置是配置入口，浏览器是高频工具窗口，藏两层点击等于没有入口。

## 后果与防回退

- 悬浮条第三段现在有 4 个位置（笔记本/浏览器/设置/关闭），窄窗口下更挤；后续若再加常驻入口，应先评估把低优先级项收进设置面板，而不是继续横向加图标。
- 按钮显隐依赖 `bridge.openBrowserWindow` 是否存在：新增 bridge 方法时如果只在 desktop preload 实现、忘了共享 `DesktopBridge` 类型，按钮会静默不出现；类型合并后由 typecheck 兜底。
- 不允许把入口改成「在 renderer 里直接创建窗口」或「由 Agent 工具调用打开浏览器」：窗口所有权仍在 desktop 主进程，本按钮只发一次打开请求。

## 验证

- 自动化：
  - `packages/ui/test/WorkspaceControls.test.tsx`：有 `onOpenBrowser` 时渲染「打开浏览器」并转发点击；缺省时不渲染。
  - `packages/ui/test/FloatingBarApp.navigation.test.tsx`：使用 `createConversationBridge()` 加 `openBrowserWindow` mock，点击后调用一次。
  - UI 全量测试、`@answra/ui` typecheck、`pnpm tokens:check`、`pnpm architecture:check` 通过。
- 实机（Windows 11 + Electron 35.0.0）：待用户按悬浮条按钮点验——窗口应打开或聚焦，快捷键 `Ctrl+Shift+B` 仍可用；发现异常补记在本小节后随修复更新。
