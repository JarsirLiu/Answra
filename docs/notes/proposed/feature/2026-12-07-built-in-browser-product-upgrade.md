# Note：内置浏览器从 Agent 内嵌窗口升级为可用浏览器（差距清单与分阶段方案）

状态：提案

## 问题

内置浏览器目前是「Agent 能操作的内嵌窗口」，不是「用户愿意日常使用的浏览器」。2026-12-07 复测 `www.colorect.cloud` 时，用户的第一反应是「我的 Edge 能开，你内置的不行」，暴露的不是单个缺陷，而是与真实浏览器之间的一整段能力差距：

1. **缺少浏览器层行为。** 内置浏览器是 Electron（只有 Chromium content layer），Chrome/Edge 的 browser layer 才有 `SSLCommonNameMismatchHandling`、证书错误页、右键菜单、查找、下载 UI、权限提示、快捷键等。Electron 不会自动获得这些。
2. **没有用户数据。** 独立 `persist:answra-browser` partition 是空 profile；书签、历史、Cookie、密码、扩展、自动填充全部不可用。用户每次都要重新登录。
3. **错误不可诊断。** `BrowserWindowState.error` 只有 `navigation-failed` 一个布尔语义，界面只显示「加载失败」，没有错误码、原因和重试入口。
4. **标签/窗口能力弱。** 上限 8 个标签、无拖拽/固定/溢出菜单、无会话恢复；窗口关闭即丢失全部标签。
5. **没有设置面。** 下载目录、权限、缩放、UA/语言/代理、DevTools 都没有入口。
6. **UI 只有两行 DOM chrome。** 页签条 + 导航/地址栏，没有菜单、右键、补全、新标签页历史。

差距不是 CSS 问题。BrowserOS 是 Chromium fork，浏览器 UI 和网络栈原生具备；本项目是 Electron 壳，必须逐项补。

## 涉及范围

- 主进程浏览器能力：
  - `apps/desktop/src/main/browser/session/browserSession.ts`：标签、导航、错误、事件、下载、查找、缩放、快捷键。
  - `apps/desktop/src/main/browser/window/browserWindowController.ts`：窗口、全屏、会话恢复入口。
  - `apps/desktop/src/main/browser/ipc/browserIpc.ts`：新增 UI ↔ 主进程通道。
  - 新增 `apps/desktop/src/main/browser/profile/`：Edge/Chrome 数据发现、只读导入、浏览器自有书签/历史存储。
- 跨进程契约：
  - `packages/shared/src/channels/browser.ts`：新增 `BrowserWindowState` 字段与新频道。
  - `packages/shared/src/schema/browser.ts`：错误详情、下载、查找、权限等 DTO。
- DOM 外壳：
  - `packages/ui/src/surfaces/BrowserWindowApp.tsx`、`BrowserWindow.css`：错误页、查找条、下载列表、标签溢出菜单、设置入口、新标签页。
- Agent 侧：
  - `apps/agent/src/browser/`：本提案前两阶段不改工具语义；只在桌面平台原语扩展时同步端口与 fake。
- 桌面装配：
  - `apps/desktop/src/main/window.ts`、`apps/desktop/src/preload/index.ts`、`apps/desktop/src/renderer/main.tsx`。
- 相关 Note：
  - [www/裸域证书名不匹配](../../implemented/bug-fix/2026-12-07-browser-www-certificate-name-mismatch.md)
  - [浏览器外壳与搜索](../../implemented/feature/2026-11-29-browser-chrome-and-search.md)
  - [内置浏览器普通窗口 UI](../../implemented/bug-fix/2026-11-29-browser-normal-window-ui.md)
  - [浏览器 Agent 工具](../../implemented/feature/2026-11-29-browser-agent-tools.md)

## 提案

目标：先把「日常能用」补齐，再接「用户数据」，最后追「UI 接近真实浏览器」。始终保留 `WebContentsView` 与现有 CDP 工具链，不改成 `<webview>`，不引入 CEF，不做 Chromium fork。

### Phase 0（已实施）：证书主机名补偿

- 主框架 `ERR_CERT_COMMON_NAME_INVALID` 时在 `www` 与裸域之间重试一次；子框架失败不再判整页失败。
- 见 `2026-12-07-browser-www-certificate-name-mismatch.md`。

### Phase 1：浏览器骨架（先让「失败可解释、操作顺手」）

**1.1 错误页与诊断**

- `did-fail-load` 收集 `errorCode` / `errorDescription` / `validatedURL` / `isMainFrame`，按主框架写入 `BrowserWindowState.failure?: { code: number; description: string; url: string }`；保留 `error` 兼容字段或迁移调用方。
- DOM 侧用错误页替换空白：显示中文原因（证书、DNS、连接重置、超时）、原始错误码、当前 URL、重试按钮。
- 错误页只对主框架显示；子框架/资源失败不阻塞页面。
- 后续可加证书错误页的「继续访问（不安全）」仅限明确用户操作，默认不提供。

**1.2 快捷键与焦点**

- 在浏览器窗口的 `webContents` 上用 `before-input-event` 统一处理：
  - `Ctrl/Cmd+T` 新标签、`Ctrl/Cmd+W` 关闭当前、`Ctrl/Cmd+Shift+T` 恢复最近关闭（内存栈即可）、`Ctrl/Cmd+Tab` 切换、`Ctrl/Cmd+1..8` 选标签。
  - `Ctrl/Cmd+L` 聚焦地址栏（main → renderer 事件）、`Ctrl/Cmd+R`/`F5` 刷新、`Alt+←/→` 前进后退、`Esc` 停止加载。
  - `Ctrl/Cmd+F` 查找、`Ctrl/Cmd+±/0` 缩放、`Ctrl/Cmd+Shift+I`/`F12` DevTools（先只在开发或设置开启时）。
- 快捷键只在浏览器窗口聚焦时生效；不注册全局快捷键，避免和用户其他应用冲突。

**1.3 右键菜单**

- 监听 `webContents` 的 `context-menu`，用 `Menu.buildFromTemplate` 构建临时菜单：后退/前进/刷新、复制/粘贴/全选、在新标签打开链接、复制链接、保存图片、检查元素。
- 菜单项按 `params` 条件启用；不设置应用菜单（`Menu.setApplicationMenu(null)` 现状不变）。

**1.4 查找页内与缩放**

- `findInPage` / `stopFindInPage` + DOM 查找条（上一个/下一个/计数/Esc 关闭）。
- 每标签独立 `zoomFactor`，`Ctrl+±/0` 修改；先不持久化，Phase 3 再考虑按 origin 记住。

**1.5 下载**

- 在浏览器 partition 上监听 `will-download`：设置默认下载目录、暴露进度/完成/失败事件、UI 下载列表（打开文件/打开目录/取消）。
- 不允许页面静默写任意路径；文件名冲突由 Electron 处理，路径只经主进程。
- 下载属于用户行为，不暴露给 Agent 工具；Agent 仍只读页面。

**1.6 权限与崩溃**

- 为浏览器 partition 设置 `setPermissionRequestHandler` / `setPermissionCheckHandler`：默认拒绝摄像头、麦克风、定位、通知、剪贴板读取等；DOM 侧弹一次授权条，按 origin 记忆（先内存，Phase 3 持久化）。
- 监听 `render-process-gone` / `unresponsive`：显示崩溃页并提供重载，不静默白屏。

**1.7 新窗口与外部协议**

- 维持 `target=_blank` 变新标签；`window.open` 继续 deny。
- 非 http(s) 协议（`mailto:`、`tel:`、自定义 scheme）默认拒绝并提示，不交给系统，避免任意协议调用。

### Phase 2：只读用户数据导入（书签 + 历史）

**2.1 数据发现**

- 新增 `apps/desktop/src/main/browser/profile/importSources.ts`：按平台列出 Chrome / Edge / Chromium 的 profile 目录：
  - Windows：`%LOCALAPPDATA%\Google\Chrome\User Data`、`%LOCALAPPDATA%\Microsoft\Edge\User Data`；
  - macOS：`~/Library/Application Support/Google/Chrome`、`~/Library/Application Support/Microsoft Edge`；
  - Linux：`~/.config/google-chrome`、`~/.config/microsoft-edge`。
- 只读发现 `Default` / `Profile *`，不写入对方目录。

**2.2 书签**

- 读取 `Bookmarks` JSON（明文），映射为内部书签（标题、URL、文件夹层级、添加时间）。
- 导入幂等：按 URL + 标题去重；用户可重复导入，不产生重复项。

**2.3 历史**

- 复制 `History` SQLite 到临时目录（浏览器运行时会锁库），只读 `urls(url, title, last_visit_time)`。
- Chrome/Edge 时间戳是 1601 纪元微秒，转 ISO；按 URL 去重、合并访问次数与最近访问时间。
- 只导入最近 N 天/N 条（可配置上限），避免一次拉入多年数据。

**2.4 存储与 UI**

- 浏览器自有数据放独立 SQLite（优先 `node:sqlite`，与 Agent 一致），位于应用 userData 下的浏览器目录；不读写共享 `config.json`。
- 设置面板新增「从浏览器导入」：选择来源、显示书签/历史数量、导入结果；导入只读、可取消。
- 新标签页展示最近历史与书签；地址栏补全数据来自同一存储。

**明确不做：** 密码、扩展、自动填充、支付信息。它们风险高、格式私有，等单独评审。

### 参考实现：opencode 内置浏览器

`D:\apps\opencode\packages\gui-plugins\src\browser\profile\` 已有一套可参考的只读导入实现：

- `sources.ts`：按平台列出 Chrome / Edge / Brave / Chromium / Vivaldi / Opera 等数据目录与 profile，导入结果按 `key` / `access` / `locked` / `read` 分类失败，不静默回退。
- `chromium.ts`：Windows 用 `Local State` 的 `encrypted_key` 经 DPAPI 解出 AES-256-GCM 密钥；macOS/Linux 用 Safe Storage 密码派生 AES-128-CBC。`v20` app-bound 加密直接标记为 `protected`，不尝试破解。
- 读取时先做数据库快照（避免浏览器运行时锁库），并且只解密用户选中站点的 host，减少无谓的密钥使用面。
- 导入是显式动作：先列出可导入的浏览器与 profile，再按站点选择，最后显示导入数量；不是启动时自动搬运。

可借鉴的是路径表、时间戳换算、失败分类与「按需解密」；不复用它的 Effect/Solid 结构与直接操作 profile 目录的方式。落点仍按本提案：桌面 main 的 `browser/profile/` 只读导入，数据写入 `persist:answra-browser`，Cookie 仍留到 Phase 3 单独评审。

### Phase 3：登录态（Cookie）导入，单独评审

- 仅作为显式可选项，默认关闭；弹窗说明「会复制你在 Edge/Chrome 的登录状态」。
- Windows 需要读取 `Local State` 的 `os_crypt.encrypted_key`，经 DPAPI 解出 AES 密钥，再解密 `Network/Cookies` 的 `encrypted_value`；macOS 走 Keychain，Linux 走 libsecret。
- 解密结果只经 Electron `session.cookies.set` 写入 `persist:answra-browser`；不落日志、不进共享配置、不上报。
- 失败一律 fail-closed：解密不可用就提示，不回退明文或忽略证书。
- 该阶段需要独立 Note 与安全评审；在完成前不得用「直接复用浏览器 profile 目录」绕过。

### Phase 4：UI 接近真实浏览器

- 标签：溢出下拉、拖拽排序、中键关闭、右键菜单、固定标签；上限从 8 提高前先评估内存。
- 地址栏：历史/书签补全、安全状态、复制地址、粘贴并前往。
- 新标签页：历史、书签、常用站点、搜索；替代当前固定的 data URL 页面。
- 设置面板：下载目录、权限、缩放、DevTools、导入入口。
- 视觉：沿用 `packages/ui` token 与控件原语；不引入第二套按钮/菜单结构（遵守 `AGENTS.md` 的 UI 原语约束）。
- 会话恢复：把打开的标签 URL 与活动标签写入浏览器自有存储，启动时恢复（可选开关）。

### 状态所有权与数据流

- 主进程仍是唯一 owner：标签、页面事实、错误、下载、权限、导入结果都由 `browserSession` / 新 profile 模块持有。
- DOM 只消费 `BrowserChannels` 推送，不直接读磁盘、不持有标签状态。
- 新增字段/频道必须先改 `packages/shared` 类型与 schema，再改 preload 与 UI。
- Agent 工具语义不变；新能力默认不暴露给模型，避免工具面膨胀。

## 影响表面

- **用户可见：** 错误页、快捷键、右键菜单、查找、缩放、下载、权限提示、崩溃恢复、标签菜单、地址栏补全、新标签页、导入设置。
- **IPC/协议：** `BrowserWindowState` 新增 `failure`、下载/查找/权限/导入频道；preload 暴露对应桥方法；旧字段保留或按调用方迁移。
- **持久化：** 新增浏览器自有 SQLite（书签、历史、可选会话恢复、可选权限记忆）；不进入 Agent transcript、不进入共享 `config.json`。
- **安全边界：** 不引入全局忽略证书、不静默导入登录态、不把下载/权限交给 Agent、不放宽 URL 校验。
- **平台：** 导入路径与 DPAPI/Keychain 是平台相关代码，必须留在 desktop main，不能进 `@answra/shared`。

## 曾考虑的替代方案

- **换成 `<webview>` 标签重做外壳：** 舍弃。隔离与 CDP 能力都弱于 `WebContentsView`，现有快照/点击/截图链路要重写，收益只是省一点主进程代码。
- **嵌入 CEF 或自建 Chromium fork：** 舍弃。构建、签名、升级成本远超本项目，且与 Electron 主程序重复。
- **在 Windows 上改用 WebView2 共享 Edge 登录态：** 舍弃。只覆盖 Windows，macOS/Linux 无对等能力；WebView2 与 Edge 的 profile 共享也有版本与锁问题。
- **直接把 partition 指到 Chrome/Edge 的 User Data 目录：** 舍弃。会与用户正在运行的浏览器争锁、可能写坏对方 profile，且 Electron/Chromium 版本差异不可控。
- **通过扩展或 CDP attach 复用用户真实浏览器：** 舍弃（作为本提案方案）。需要用户改启动参数或装扩展，且无法解决内置窗口本身的能力缺口；可作为未来「连接用户浏览器」的独立能力，不替代内置浏览器。
- **先做 Cookie 导入再补 UI：** 舍弃。登录态收益大但风险最高；没有错误页、权限、下载这些基础，导入后体验仍然破碎。
- **只修证书问题就结束：** 舍弃。证书只是用户第一次撞到的墙，后面还有登录、下载、错误诊断等连续缺口。
- **把浏览器全部能力暴露给 Agent：** 舍弃。工具面膨胀、权限放大；Agent 仍只通过现有快照/点击/填写/截图工作。

## 验收标准

- **Phase 1**
  - 可观察：导航失败显示中文原因 + 错误码 + 重试；快捷键、右键菜单、查找、缩放、下载、权限提示、崩溃页均可用，且不影响 Agent 工具。
  - 自动化：`browserSession` 覆盖错误详情、下载事件、查找结果、权限决策、`before-input-event` 映射；`BrowserWindowApp` 覆盖错误页/查找条/下载列表（mock bridge）。
  - 实机：Windows 上打开证书错误、断网、404、下载文件、拒绝/允许摄像头、崩溃页各一次。
- **Phase 2**
  - 可观察：选择 Edge/Chrome 后显示书签/历史数量；重复导入不重复；新标签页能看到导入数据；地址栏可补全。
  - 自动化：Bookmarks JSON 解析、History SQLite 复制/时间戳转换/去重、导入幂等；不依赖真实用户目录（fixture）。
  - 实机：在装有 Edge 与 Chrome 的机器上各导入一次，确认不修改对方目录。
- **Phase 3**
  - 可观察：显式勾选后导入 Cookie，目标站点保持登录；拒绝勾选时完全不动。
  - 自动化：解密适配器用 fixture 密钥；失败路径 fail-closed；日志扫描确认无 Cookie 值。
  - 实机：Windows DPAPI 路径至少一次；macOS Keychain 另测。
- **Phase 4**
  - 可观察：标签溢出/拖拽/固定、地址栏补全、新标签页历史、设置面板、会话恢复。
  - 自动化：标签布局纯函数、补全排序、会话恢复序列化；UI 组件用 mock bridge。
  - 实机：20+ 标签、重启恢复、缩放与查找组合操作。

## 风险

- **Electron content layer 缺口持续存在。** 右键菜单、查找、下载、权限、证书错误页都要自己实现；后续 Electron 升级不会自动补齐。
- **安全边界。** Cookie 导入涉及 DPAPI/Keychain 与登录态，任何日志、崩溃转储或错误上报都可能泄露；Phase 3 必须单独评审并默认关闭。
- **对方浏览器格式变化。** Chrome/Edge 的 Bookmarks/History/Cookies schema 会变；导入器必须容错、失败不阻塞浏览器启动，并保留版本探测。
- **profile 锁与权限。** 浏览器运行时 SQLite 被锁；只读复制失败要提示用户关闭浏览器，不能静默失败。
- **与隐身/捕获保护的交互。** 浏览器窗口已有 capture protection 与全屏限制；权限提示、下载面板、DevTools 不能绕过这些边界。
- **标签上限与内存。** 提高标签数会放大每个 `WebContentsView` 的内存；需要先测再调，不盲目取消上限。
- **范围膨胀。** 浏览器是长期产品面，不是一次任务；按 Phase 交付，每阶段单独 Note 与验收，避免一次性大改。
