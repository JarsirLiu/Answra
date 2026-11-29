# Note：浏览器浮窗恢复为可用的普通窗口 UI

状态：已实施

## 问题

切片 1/2 的浏览器窗口在实机上表现得像「坏掉的半屏页面」：

- 标签条与工具栏只占窗口左上角约 500px，右侧大片空白；页面区域虽铺满窗口，却与 chrome 不同宽。
- 窗口顶部多出 Electron 默认的 `File / Edit / View / Window / Help` 菜单条，不像浏览器。
- 地址栏只接受 `https://` 开头的完整地址，用户输入 `example.com`、`localhost:3000` 会被静默拒绝。
- 新标签页是纯白 `about:blank`，没有任何提示，用户误以为页面加载失败。

用户明确要求「是正常的浏览器 UI、用户能正常使用浏览器」，并指定参考 `D:\apps\ZCode` 的浏览器外观。本 Note 记录这次修复的边界：只修**外壳布局与输入**，不改 `WebContentsView` 架构、不引入 `<webview>`、不动 Agent 工具语义。

## 涉及范围

- 代码/模块：
  - `apps/desktop/src/renderer/main.tsx`：按 `?surface=` 给 `<html>` 写 `data-surface`，浏览器单独标记。
  - `packages/ui/src/styles/base.css`：仅对 `html[data-surface="browser"]` 把 `html/body/#root` 还原成 `100%`，其他 surface 继续用 `fit-content`。
  - `apps/desktop/src/main/index.ts`：`Menu.setApplicationMenu(null)`，去掉默认应用菜单。
  - `packages/shared/src/channels/browser.ts`：新增 `normalizeBrowserUrl`，`parseBrowserUrl` 复用它补全无协议地址。
  - `packages/shared/src/index.ts`、`packages/shared/test/browserSchema.test.ts`：导出与归一化测试。
  - `packages/ui/src/surfaces/BrowserWindow.css`：标签条与工具栏分层、地址栏胶囊化。
- 不触及：窗口所有权、标签 residency、CDP 绑定、快照契约、IPC 频道、Agent 领域、preload 方法；不升级 Electron（仍为 35.0.0）。

## 影响表面

- **用户行为**：chrome 铺满窗口宽度；没有原生菜单条；输入裸域名或 `localhost:3000` 可直接打开；地址栏呈胶囊形并与工具栏分层。
- **其他窗口**：`main`、`reply-bar`、`surface`、截图框选中 `<html>` 没有 `data-surface="browser"`，`fit-content` 自适应与浮窗尺寸逻辑完全不变。
- **不触及**：浏览器仍不是 Agent 工具，不产生 tool-call 条目；不导入 Chrome cookie/localStorage；不控制用户真实浏览器。

## 决定

1. 浏览器是「填满窗口的普通页面」，不是按内容缩放的浮窗；尺寸例外只作用于 `data-surface="browser"`，不修改全局 `fit-content` 约定。
2. 应用菜单直接清空，而不是替换成自定义菜单：浏览器不需要任何菜单项，也更不需要 Electron 的默认菜单。
3. 地址补全放在 shared 的 `parseBrowserUrl`，让 renderer 输入、IPC 校验与 `loadURL` 共用同一条有界路径；各层不再各自拼协议。
4. 不改载体：仍是 `WebContentsView` + main 拥有窗口；ZCode 的 `<webview>` 路线只参考其全屏布局与视觉分层，不移植其 guest 生命周期。
5. 裸域名只补全协议，不做搜索；搜索是产品决策，另立 Note。

## 根因

`packages/ui/src/styles/base.css` 的 `body { width: fit-content; height: fit-content }` 是为「窗口按内容缩放」的浮窗设计的。`BrowserWindowApp` 复用同一份全局样式和 `index.html`，但没有像其他 surface 那样接 `useFitContent`，也没有覆盖 `html/body/#root` 的尺寸。于是 `.browser-window-root { width: 100% }` 只解析到工具栏内容的固有宽度（约 500px），被钉在左上角；原生 `WebContentsView` 按窗口内容宽度定位，所以页面区域反而是满宽的，两者错位。

菜单条则是因为仓库从未调用 `Menu.setApplicationMenu(null)`；浏览器是唯一一个有框的窗口，Electron 默认菜单只在它上面可见。地址栏拒绝裸域名来自 `parseBrowserUrl` 只校验完整 `http(s)://` 地址，且没有像 ZCode 的 `normalizeBrowserUrl` 那样补全协议。

## 修复

1. 在 renderer 入口按 surface 标记 `<html>`，CSS 只在 `data-surface="browser"` 时把根容器改成 `width/height: 100%`。这是对「浮窗全局 fit-content」的局部例外，不新增第二套外壳样式。
2. 启动时 `Menu.setApplicationMenu(null)`；浮窗本来就不需要应用菜单，浏览器也不需要 Electron 默认菜单。
3. `normalizeBrowserUrl` 按浏览器地址栏习惯补全：公网域名走 `https`，`localhost`、回环地址与显式非默认端口走 `http`；显式非 http(s) 协议、凭据、搜索词一律拒绝。`parseBrowserUrl` 作为 IPC 与导航的唯一校验入口复用它，返回的总是可直接 `loadURL` 的完整地址。
4. chrome 视觉分层：标签条用面板底色，工具栏用纸色，活动标签用不透明纸色，地址栏用胶囊与聚焦描边。只调整样式令牌，不新增控件原语。

## 曾考虑的替代方案

- **让浏览器 surface 也调用 `useFitContent`**：与其他窗口一致，但 `fitContent` 会把窗口缩到 chrome 内容宽度，与「普通可缩放浏览器窗口」的目标相反；且会引入 resize 回环。舍弃。
- **把 `body { fit-content }` 全局改成 100%**：会破坏主浮窗「胶囊大小即窗口大小」的全部既有几何逻辑。舍弃，改用 surface 作用域选择器。
- **浏览器窗口 `frame: false` + renderer 自绘标题栏**：更接近 ZCode，但会重做窗口拖拽/缩放/系统按钮，且 ZCode 的动机会把原生层换成 `<webview>`，与本仓库明确拒绝的架构冲突。舍弃。
- **给浏览器挂自定义应用菜单（ZCode 路线）**：ZCode 用本地化菜单替换默认菜单；浏览器不需要任何菜单项，直接清空更少代码、更少状态。舍弃。
- **在 shared 里用 `new URL()` 归一化**：shared 编译目标没有 DOM/Node 类型，不能引用全局 `URL`；用正则做有界校验。舍弃。
- **地址栏把无协议输入当搜索词**：需要替用户选搜索引擎，属于产品决策且泄露输入到第三方；本轮只补全地址。舍弃。

## 后果与防回退

- 新增 surface 时若复用 `index.html` 又需要铺满窗口，必须显式给 `<html>` 写 `data-surface="browser"` 之外的标记并补一条 CSS 例外；不能把 `body` 的 `fit-content` 全局改掉。
- `Menu.setApplicationMenu(null)` 是全局的：将来若某个有框窗口确实需要应用菜单，必须显式 `Menu.setApplicationMenu(buildFromTemplate(...))` 恢复，不能假设默认菜单还在。
- `parseBrowserUrl` 现在会补全协议，因此它返回的不再是「原样输入」；任何把返回值当作用户原文展示的地方都要重新取原始字符串。导航校验与 `loadURL` 必须继续共用这个返回值，不能再各自拼协议，否则会绕过校验。
- 裸域名补全只覆盖可识别的 host，搜索词仍被拒绝；若将来要支持搜索，必须另立 Note 指定搜索引擎与数据处理边界。
- 浏览器仍是 `WebContentsView` 原生层，chrome 只能用 DOM 画在预留高度里；不要试图用 DOM 浮层盖住页面区域。

## 验证

- 自动化：
  - `packages/shared/test/browserSchema.test.ts`：裸域名补 `https`、`localhost`/回环/私网端口补 `http`、完整地址不变、非网络协议与凭据与搜索词拒绝。
  - `packages/ui/test/BrowserWindowApp.test.tsx`、`packages/ui/test/FloatingBarApp.navigation.test.tsx`：工具栏/tab 行为回归通过。
  - `@answra/shared`、`@answra/ui`、`@answra/desktop` typecheck 通过；`pnpm tokens:check`、`pnpm architecture:check` 通过。
- 实机（Windows 11 + Electron 35.0.0）：待用户按悬浮条地球按钮或 `Ctrl+Shift+B` 重开浏览器核对——chrome 应铺满窗口、无 File/Edit 菜单、输入 `example.com` 能打开、标签切换与全屏正常。异常记录在本小节后随修复更新。
