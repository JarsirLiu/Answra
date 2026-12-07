# Note：拆分浏览器会话并收敛 chrome 侧状态来源

状态：已实施

## 问题

内置浏览器第一轮交互做完后做了一次横向质量复盘，发现三类问题不在功能层面、但会持续误导后续维护：

1. **单文件多职责。** `apps/desktop/src/main/browser/session/browserSession.ts` 727 行，同时承担标签生命周期、webContents 事件与导航状态机、CDP 工具命令分发、原生 view 挂载与让位。其中 `execute()` 单函数约 87 行 / 8 个命令分支，超过仓库 §8 的一屏参考线与 400 行文件检查线，且没有例外说明。
2. **同一状态有两个 writer。** 地址栏 `address` 既由用户输入写，也由 `state.url` 变化的 effect 写。页面内跳转或重定向完成时，正在输入的草稿会被覆盖。另一个字段 `secure` 从**未提交的输入草稿**推断锁图标，属于 §4 禁止的推演状态。
3. **契约里混入了不可信字段。** `toggleBrowserFullscreen()` 在 `setFullScreen()` 之后同步读 `isFullScreen()` 回填返回值；Windows 上全屏切换是异步的，读到的可能是旧值。UI 实际只用 `blocked`，该字段是纯粹的假来源。
4. **新标签页识别比对完整 data URL。** Chromium 可能重新序列化 `data:` URL 的百分号编码，字节不一致时地址栏会露出一整条 data URL。

## 涉及范围

- `apps/desktop/src/main/browser/session/browserSession.ts`：收缩为组合根 + 标签 CRUD + 页面事实。
- 新增 `session/tabEntry.ts`：单个标签的 webContents 事件接线、加载/错误/图标事实、证书 www 互换、导航与前进后退刷新、工具加载等待。
- 新增 `session/viewMount.ts`：`WebContentsView` 挂载/卸载、content bounds 与 chrome insets 应用。
- 新增 `session/toolCommands.ts`：`BrowserExecuteCommand` 的 schema 校验、分支分发与结果投影，依赖窄端口 `BrowserToolPort`。
- 新增 `session/sessionState.ts`：标签条目、顺序、挂载、bounds、序号、disposed 的共享状态形状。
- `apps/desktop/src/main/browser/session/newTabPage.ts`：`displayBrowserUrl` 改为按协议 + MIME 前缀识别新标签页。
- `packages/ui/src/surfaces/BrowserWindowApp.tsx`：地址栏改为「草稿或已提交地址」单一来源；安全图标跟随已提交 URL；标签条空白落点按「移到末尾」处理；外观分组改为挂载时读一次。
- `packages/ui/src/surfaces/SurfaceWindowApp.tsx`：同样是独立窗口，外观分组改为挂载时读一次，避免每次渲染重写令牌。
- `packages/shared/src/channels/browser.ts`、`bridge.ts`、`apps/desktop/src/main/window.ts`、`browserWindowController.ts`：`Fullscreen` 返回值收窄为 `{ blocked }`。
- 测试：`apps/desktop/test/browserSession.test.ts`、`browserWindowController.test.ts`、`browserIpc.test.ts`、`newTabPage.test.ts`、`preloadAnswerBrowserBridge.test.ts`、`packages/ui/test/BrowserWindowApp.test.tsx`。

## 决定

- **按职责拆文件，不复制状态。** `browserSession` 仍是标签生命周期的唯一 writer；`sessionState` 只提供共享状态形状，`tabEntry`/`viewMount`/`toolCommands` 都接收它并按需读写，没有第二份 `entries`、`layout` 或 bounds。
- **工具命令只依赖窄端口。** `toolCommands` 不 import Electron、不持有 view，只调用 `listTabs / newTab / closeTab / selectTab / hasTab / snapshot / navigateAndSnapshot / evaluate / evaluateAsync / screenshot`。命令的失败码与 schema 校验留在这一层。
- **地址栏单一来源。** `addressDraft: string | null`，`null` 表示跟随已提交的 `state.url`；用户输入只写草稿，提交/失焦/Esc 都回到 `null`。页面 URL 变化不再写地址栏，因此不会覆盖正在输入的文本。
- **安全图标跟随已提交 URL。** `secure` 从 `state.url` 推导，输入框里的草稿不改变当前页面的安全事实。
- **全屏返回值只回报拒绝。** 全屏事实只经 `enter-full-screen` / `leave-full-screen` 事件推送的 `State` 提供，同步 invoke 不再猜当前状态。
- **新标签页按前缀识别。** `isNewTabUrl(url) = url.startsWith("data:text/html")`；用户输入已被 `parseBrowserUrl` 限制为 http(s)，不会误判外部页面为空白页。
- **拖到标签条空白处 = 移到末尾。** 落到具体标签仍按目标下标插入；标签的 `drop`/`dragover` 阻止冒泡，避免同一次拖放被容器再按「末尾」处理一次。
- **独立窗口的外观偏好只在挂载时读一次。** `loadColorGroups()` 返回新对象；若在渲染期直接传给 `useAppTheme`，每次地址栏输入都会重写全部 `:root` 令牌并触发标题栏主题上报。用 `useMemo(loadColorGroups, [])` 固定引用。

## 曾考虑的替代方案

- **只在文件头注释写「暂不拆」。** 舍弃：`execute` 的命令分支与 Electron view 生命周期无关，拆开后测试与新增命令都更便宜；仅加注释会把结构问题留成惯例。
- **把地址栏草稿继续放在 effect 里，用 focus 标志防覆盖。** 舍弃：焦点不等于「用户改过内容」，回车后焦点仍在输入框，会阻止地址栏跟随新地址。用 `null` 表示「未编辑」只有一个判据。
- **让 `Fullscreen` 返回 `{ fullscreen, blocked }` 并在事件到达后再 resolve。** 舍弃：UI 不需要该字段，等待事件反而把 invoke 变成第二个状态通道。直接删字段，状态只走 `State`。
- **给新标签页 URL 加哨兵字符串再比对。** 舍弃：仍依赖 data URL 的编码细节；按协议前缀判断与 Chromium 序列化无关。

## 后果与防回退

- 正面：`session` 目录单文件均低于 400 行，`execute` 降到 124 行文件内的单层分发；地址栏不再有双 writer；全屏状态只有一个来源；新增标签页不会再露出 data URL。
- 代价：`tabEntry` 与 `browserSession` 通过 `TabEntryHost` 回调通信，读代码时需要同时看两处；`toolCommands` 的端口方法增加时要同步宿主实现。
- 防回退：
  - 不得在 `browserSession` 之外再建第二份 `entries` / `layout` / `mountedTabId`；共享状态只经 `BrowserSessionState`。
  - 不得让 `toolCommands` 直接 import Electron 或 `WebContentsView`；平台原语只经 `BrowserToolPort`。
  - 地址栏不得再新增「url 变化时写输入框」的 effect；用户输入只写草稿，`state.url` 只在草稿为 `null` 时显示。
  - `secure` 不得从 `address` / 草稿推导，只能从已提交 URL。
  - `Fullscreen` invoke 的返回值不得重新加入 `fullscreen` 字段；全屏事实只来自窗口事件推送。
  - 新标签页识别不得改回完整 URL 全等比较。
  - 标签条容器的 `drop` 必须先由具体标签 `stopPropagation` 拦下，否则一次拖放会被移动两次。
  - 独立窗口传给 `useAppTheme` 的 `colorGroups` 必须是稳定引用（`useMemo`），不得在渲染期调用 `loadColorGroups()`。

## 移除内容

- 从 `browserSession.ts` 移出、职责不变的实现（不是删除能力）：
  - `createEntry` 与全部 webContents 事件接线、`markLoading/markLoaded/markStopped/markFailed`、证书互换、`acceptFaviconUrl` → `tabEntry.ts`。
  - `mountActive/unmount/applyBounds/closeContents/setContentBounds/setChromeInsets/normalizeInset` → `viewMount.ts`。
  - `execute` 的命令分支、`waitForLoad`、`toolFailure`、截图大小检查 → `toolCommands.ts`。
  - 标签条目、顺序、挂载、bounds、序号、disposed 的状态形状 → `sessionState.ts`。
- 从公开返回值移除：`BrowserChannels.Fullscreen` 的 `fullscreen` 字段（保留 `blocked`）。
- 从地址栏移除：`state.url` 变化时写输入框的 effect（草稿改由 `null` 表示「未编辑」）。
- 从新标签页识别移除：完整 data URL 全等比较。

## 重新引入条件

- 若未来工具命令必须直接访问 `WebContentsView` 或 Electron 事件，先扩展 `BrowserToolPort`，不把 Electron import 放回 `toolCommands.ts`。
- 若实现标签挂起并且布局可能没有 active，`getTabsState` 的 `activeTabId` 应改为可选或改为 `undefined`，不要恢复「把第一个标签标成 active」的兜底。
- 若 `Fullscreen` 的调用方确实需要同步结果，改为等待 `enter/leave-full-screen` 事件后再 resolve，而不是恢复同步读 `isFullScreen()`。
- 若地址栏需要「加载中显示目标 URL」，把目标地址作为显式状态加入 `BrowserWindowState`，不要在 UI 里再加第二个 writer。

## 验证

- `pnpm --filter @answra/desktop exec vitest run test/browserSession.test.ts test/browserWindowController.test.ts test/browserIpc.test.ts test/newTabPage.test.ts test/preloadAnswerBrowserBridge.test.ts`：48 个测试通过。
  - 标签生命周期、证书互换、工具命令、chrome insets 行为在拆分后保持不变。
  - 全屏 invoke 只返回 `{ blocked }`；`State` 仍携带从窗口读到的 `fullscreen`。
  - 重新序列化的 `data:text/html` URL 在地址栏显示为空。
- `pnpm --filter @answra/ui exec vitest run test/BrowserWindowApp.test.tsx test/browserChromeDrag.test.ts test/browserChromeMetrics.test.ts`：23 个测试通过。
  - 页面 URL 变化不覆盖正在输入的草稿；锁图标跟随已提交 URL。
  - 标签落到另一个标签仍按目标下标移动且只调用一次；落到标签条空白处移到末尾。
- `pnpm --filter @answra/desktop typecheck`、`pnpm --filter @answra/ui typecheck`：通过。
- `pnpm exec biome check`（上述目录）：通过。
