# Note：浏览器外壳改为完整浏览器布局并接入必应搜索

状态：已实施

## 问题

修复外壳宽度与默认菜单后，浏览器仍不像用户能正常使用的浏览器：

- 页签只是两个并列按钮，没有 favicon、页签形状与「活动页签接入工具栏」的视觉，用户觉得「很难看」。
- 工具栏极简，没有普通浏览器的「后退 / 前进 / 刷新 + 搜索或输入 Web 地址」omnibox 语义。
- 新标签页是一张纯白 `about:blank`，没有搜索框和常用站点，用户不知道能干什么。
- 地址栏只认网址；输入「今天天气怎么样」这类搜索词被静默拒绝。

用户给出目标布局（Edge/Chrome 风格），并明确两项选择：搜索默认走**必应**、**不显示书签栏**（项目也不导入真实 Chrome 收藏夹）。本 Note 记录这次 UI 与搜索入口的决策。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/channels/browser.ts`：页签条高度由 32 调为 40；新增 `BROWSER_SEARCH_BASE_URL` 与 `resolveBrowserAddress`；保留 `parseBrowserUrl` 作为 IPC/导航的安全校验。
  - `apps/desktop/src/main/browser/session/newTabPage.ts`（新增）：内置新标签页的 data URL，含 Bing 搜索表单与静态常用站点，无脚本、无本地数据读取。
  - `apps/desktop/src/main/browser/session/browserSession.ts`：无地址新标签页加载内置页；地址栏/页签/快照中的内置页 URL 显示为空串。
  - `packages/ui/src/surfaces/BrowserWindowApp.tsx`：页签首字图标、真实页签 DOM、导航键 + 带搜索图标的 omnibox，提交时走 `resolveBrowserAddress`。
  - `packages/ui/src/surfaces/BrowserWindow.css`、`packages/ui/src/styles/tokens.css`：页签形状、 omnibox 胶囊与圆角令牌。
  - `packages/shared/test/browserSchema.test.ts`、`packages/ui/test/BrowserWindowApp.test.tsx`、`apps/desktop/test/browserSession.test.ts`、`apps/desktop/test/browserWindowController.test.ts`：搜索路由、新标签页加载与事实显示。
- 不触及：窗口所有权、`WebContentsView` 载体、CDP 绑定、快照 schema、IPC 频道、Agent 工具与领域、preload 方法；不升级 Electron。

## 影响表面

- **用户行为**：打开浏览器即看到带 Bing 搜索框的新标签页；地址栏输入搜索词会打开必应结果页，输入裸域名或 `localhost:3000` 仍走网址导航；页签有站点真实 favicon、标题省略、关闭按钮与活动态。
- **隐私**：搜索词只发往 `www.bing.com`，不扩散到其他第三方；新标签页站点入口是静态链接，不读取用户 Chrome 收藏夹、cookie 或历史。
- **几何**：页签条 40px + 工具栏 48px，原生 `WebContentsView` 仍按同一个 `BROWSER_CHROME_HEIGHT` 从 88px 开始布局，resize/全屏路径不变。
- **不触及**：浏览器仍不是 Agent 工具，不产生 tool-call 条目；不给 renderer 页面正文；书签栏按用户选择隐藏。

## 决定

1. 搜索固定为必应，域名写死在 shared 常量里；地址栏与新标签页共用同一目标，避免两套搜索配置漂移。
2. 地址栏解析分两层：`resolveBrowserAddress` 负责把用户输入解析成完整 URL（网址或搜索），`parseBrowserUrl` 继续作为 IPC 与导航的唯一安全校验；显式非 http(s) 协议、凭据与空输入仍拒绝。
3. 新标签页是 `data:` URL 的静态 HTML，不新增打包资源、不引入脚本；这样 guest 生命周期最简单，也避免为「起始页」单独建频道。
4. 新标签页的 URL 在地址栏、页签与快照里统一显示为空串，避免把 data URL 泄漏给模型或展示给用户。
5. 页签展示站点**自身声明**的真实 favicon（见「三次修订」）：不调用任何第三方 favicon 服务，图标 URL 只来自 Electron `page-favicon-updated` 事件（即页面自己已经加载的资源），不改变搜索词只发往必应的隐私边界。
6. 不显示书签栏；用户明确选择隐藏，且导入 Chrome 收藏夹本来就与项目边界冲突。
7. 不引入 ZCode 的 `<webview>`：它的 guest claim/release/rebind 是已记录的事故源，本仓库仍用 `WebContentsView`。

## 曾考虑的替代方案

- **地址栏搜索走 `@answra/agent` 的 WebSearch 工具**：舍弃。那是 CLI coding 的 HTTP 搜索工具，返回文本结果而非浏览器页面；用户在浏览器地址栏搜索应留在浏览器里。
- **新标签页用本地 HTML 文件 + `file://`**：舍弃。需要新增打包资源与路径注入；data URL 同样能承载静态表单与链接，且不碰文件系统。
- **调用第三方 favicon 服务（如 `google.com/s2/favicons`）**：舍弃。会把用户访问过的域名发给第三方 URL。改用 Electron `page-favicon-updated` 事件里的站点自身图标 URL，不新增对外请求。
- **ZCode 的 React DOM `<webview>` 方案**：舍弃。本仓库明确不用 `<webview>`，且原生 view 才能保证页面与 Agent CDP 的单一所有权。
- **把搜索词直接交给模型或 agent 决定引擎**：舍弃。多一次模型往返且引入不确定性；用户已指定引擎。

## 后果与防回退

- 搜索引擎常量只有一处：将来换引擎必须改 `BROWSER_SEARCH_BASE_URL` 与新标签页 HTML 的 `action`，并同步更新 Note；不能让两处各写各的。
- `resolveBrowserAddress` 现在会把无协议文本变成搜索 URL，因此「地址栏输入被拒绝」只保留给显式非网络协议与凭据；任何把 `parseBrowserUrl` 当作「用户输入合法性」判断的地方都要重新审视，真正的安全门是 `parseBrowserUrl` 对最终 URL 的校验。
- data URL 新标签页没有脚本，不能承载「添加快捷方式」等交互；若将来要可编辑快捷入口，必须另立 Note 并加持久化契约，不能偷偷塞脚本进页面。
- 页签条高度进入 shared 常量后，DOM 高度与原生 bounds 必须同时改；只改 CSS 会让页面区域被多盖或少留 8px。
- 不导入 Chrome 收藏夹是有意边界；不要为了「像截图」加书签栏又从浏览器配置里读数据。

## 验证

- 自动化：
  - `packages/shared/test/browserSchema.test.ts`：搜索词 → 必应 URL、裸域名/本机地址仍走网址、非网络协议与凭据仍拒绝。
  - `packages/ui/test/BrowserWindowApp.test.tsx`：地址栏占位文案「搜索或输入 Web 地址」、搜索词经 bridge 导航到 Bing URL；原有导航/标签/全屏断言保持通过。
  - `apps/desktop/test/browserSession.test.ts`：新标签页加载 data URL、URL 事实为空、bounds 随 shared 高度；`browserWindowController.test.ts`：非网络地址仍被拒绝。
  - 全量测试、`pnpm tokens:check`、`pnpm architecture:check`、`pnpm notes:check --warn` 通过。
- 实机（Windows 11 + Electron 35.0.0）：待用户重启 dev 后核对——新标签页出现搜索框与快捷入口，输入「今天天气怎么样」回车能看到必应结果页，页签形状与地址栏符合预期；异常记录在本小节后随修复更新。

## 后续修订：按 Edge 外观再对齐

用户对比 Edge 后反馈「搜索框、发送按钮、地址栏、tab 都不对，尤其 tab 看不到」。据此再做一次视觉收敛，并加固 chrome 可见性：

- **新标签页搜索按钮**：从 `&#128269;` emoji 改为内联 SVG 放大镜（输入框左侧灰色、提交按钮内白色），避免 emoji 在不同字体下渲染成彩色小图标；搜索框改成一体化胶囊（白底 + 右侧蓝色提交区），高度 52px。快捷入口改为带品牌色的字母磁贴，更接近 Edge 的站点磁贴。
- **地址栏**：左侧按当前地址显示锁（`https`）或地球图标，右侧显示收藏/搜索图标；页签条与工具栏沿用不透明纸色，活动页签接到工具栏。
- **chrome 可见性加固**：`showWhenReady` 在窗口就绪后重新调用 `setContentBounds(created.getContentBounds())`。首帧 `getContentBounds()` 可能为空，若不在就绪后重算，`WebContentsView` 会按默认全尺寸盖住顶部 DOM chrome。窗口 resize 仍走原有 `resize` 监听。
- 不新增频道、IPC 或 window 控制按钮；最小化/最大化/关闭仍由系统标题栏承担。
- **根因修复：answer profile 的 preload 缺浏览器 API**。`pnpm dev` 默认走 `answer` profile，preload 入口是 `src/preload/answer.ts`，产物覆盖 `out/preload/index.cjs`；而浏览器窗口固定加载 `index.cjs`。`answer.ts` 原先没有暴露任何 `BrowserChannels` 方法，`BrowserWindowApp` 拿到的 `window.answra` 没有 `onBrowserTabs`/`onBrowserState`/`requestBrowserState`/`navigateBrowser` 等，导致页签列表恒为空、导航与标签按钮全部失效——这才是「tab 根本不存在」的真正成因，不是 CSS 或 bounds。现已把与 `index.ts` 一致的 13 个浏览器方法补进 `answer.ts`（含 `openBrowserWindow`，让悬浮条 🌐 入口在默认 profile 也可用）。新增 `apps/desktop/test/preloadAnswerBrowserBridge.test.ts` 锁住方法齐全与频道转发，防止再次回归。
- 自动化验证重复通过：shared 12、desktop 20、ui 8 个相关用例；biome、shared/desktop main/preload typecheck、profiles/notes/tokens/architecture 检查通过。

## 二次修订：接通 ready 通道 + 搜索开新标签

实机反馈「chrome 有导航键和地址栏，但页签区是空的、后退没反应」。继续排查得到第二个根因：

- **`handleReady()` 在生产代码里没有被任何地方调用**（只有单测调用）。`browserController.sendState()` 开头 `if (!rendererReady) return`，而 `rendererReady` 只能由 `handleReady()` 置真。IPC `Ready` 处理器原先只调 `sendBrowserState()`，于是 state/tabs 推送永远被丢弃——页签恒空、地址栏不更新、后退看起来失效，都是同一根因。现新增 `window.ts` 的 `handleBrowserReady()`，并在 `browserIpc.ts` 的 `Ready` 处理器改调它；`handleReady()` 会置位并在 `ready-to-show` 后走 `showWhenReady()` → `sendState()`，把 State 与 Tabs 真正发给 renderer。ZCode 的做法（`UnifiedBrowserView.handleSubmit → openUrl`）仍是当前标签导航，本仓库按用户偏好让**搜索词开新标签页**、直接网址仍当前标签导航：shared 新增 `isBrowserSearchUrl`，`BrowserWindowApp.submit` 据此改走 `newBrowserTab`。
- 回归测试：`browserIpc.test.ts` 锁住 Ready 必须调用 `handleBrowserReady` 而非 `sendBrowserState`；`browserSchema.test.ts` 覆盖搜索识别；`BrowserWindowApp.test.tsx` 断言搜索词走 `newBrowserTab` 且不再 `navigateBrowser`。
- 验证：shared 12、desktop 26、ui 8 个相关用例通过；biome、shared/desktop main typecheck 通过。实机仍需用户重启 dev 后确认页签、地址栏与后退。

## 三次修订：用站点真实 favicon 替代标题首字

用户对比后明确「不要页签左侧那种首字母 D，要像第二张图那样的真实图标」。此前为隐私舍弃 favicon、改用首字图标的决定被用户否决，据此调整：

- **图标来源**：改用 Electron `WebContentsView.webContents` 的 `page-favicon-updated` 事件，取事件携带的 `favicons[0]`。这是页面**自己已经加载**的图标 URL，不请求任何第三方 favicon 服务，因此不改变「搜索词只发必应、不向第三方泄漏访问域名」的隐私边界；ZCode 的 `BrowserTabFavicon` 也是同一思路。
- **安全过滤**：favicon URL 经 `acceptFaviconUrl` 只放行 `http(s)://` 与 `data:image/`，限制长度 2048，其余（如 `javascript:`）忽略；导航到新地址时清空旧 favicon，避免 A 站点图标出现在 B 站点标签上，等新页面事件回填。
- **契约与展示**：`BrowserTabSummary` 新增可选 `favicon` 字段随 Tabs 事件下发；renderer 的 `BrowserTabFavicon` 用 `<img referrerPolicy="no-referrer">`（规避带 localhost Referer 时防盗链 CDN 返回 403），加载失败或缺失时回退地球图标，不再渲染标题首字。CSS 去掉字母专用的字号/背景，改为 22px 图标容器 + `object-fit: contain`。
- **回归测试**：`browserSession.test.ts` 覆盖 favicon 上报、不安全 URL 忽略、导航清空与 data:image 放行；`BrowserWindowApp.test.tsx` 覆盖 `<img>` 渲染、`no-referrer`、无图标回退地球与加载失败回退。
- 验证：shared 12、desktop 12、ui 9 个相关用例通过；biome、shared typecheck、tokens/notes/architecture 检查通过。desktop main typecheck 被他人 WIP 的 `interviewIpc.ts` 未使用导入报错阻断，与本次改动无关。
