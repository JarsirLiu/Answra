# Note：浏览器切片 2——多标签页与只读快照

状态：提案

> **本 Note 自包含。** 会话压缩后不得依赖聊天记录；下面「已定决策」一节是继续实施的前提，改动其中任何一条都必须先回改对应 Note 并重新评审。
>
> **切片 3/4 修订（2026-11-29）**：用户明确推翻「浏览器不是 Agent 工具」「审批延后需在动作阶段另立决策」「文本摘要走单向帧」三条——现已决定浏览器操作就是 Agent 工具调用、不做审批、不要文字摘要，步数控制参考 ZCode。以 [浏览器操作改为 Agent 工具调用（切片 3 + 4）](../../implemented/feature/2026-11-29-browser-agent-tools.md) 为准；本 Note 的只读快照、tab 状态机、`generation` 失效与 CDP 单 flight 约束继续有效。

## 已定决策（继续实施前必读）

这些是本项目已经拍定、且已写进 [总提案](./2026-11-29-embedded-browser-panel.md) 的边界，切片 2 必须遵守：

1. **产品目标**：Answra 自有浮窗浏览器，用户正常浏览、AI 在同一页面上读快照并（后续）操作。不是控制用户真实 Chrome。
2. **浏览器不是 Agent 工具**：不注册 ToolId、不改 ToolRegistry、不写 tool-call/result 条目、不做反向 RPC。依据是 [coding 免密钥网页搜索与抓取](../../implemented/feature/2026-11-28-coding-web-search-and-fetch.md) 的防回退条款与 [产品方向与 Agent 底座](../architecture/2026-10-20-product-direction-and-agent-foundation.md) 的 token-request 边界。
3. **三层归属**：`apps/agent/src/browser/` 是平台无关核心 + 平级领域；`apps/desktop/src/main/browser/` 是桌面薄适配；`packages/ui` 只画控件。核心不新增包，通过 `@answra/agent` 的 `.` 入口暴露给 desktop（desktop 已依赖该包，禁止深导入）。
4. **CDP 的物理约束**：CDP 的协议、快照、状态机、权限策略是平台无关逻辑，归 agent 核心，**不独属于桌面端**；只有 `webContents.debugger` 的 attach/execute 那几行必须在 desktop 主进程（Electron 限制：agent 进程没有 `webContents`）。这条解释了为什么核心在 agent 而执行层在 desktop，不是设计偷懒。
5. **Electron 锁定 35.0.0**，不升级；不导入 Chrome cookie/localStorage；不用 Playwright；不做 `<webview>` / `BrowserView`；不控制真实 Chrome。升级会重开已实测的捕获保护矩阵。
6. **窗口**：独立 `BrowserWindow` + `WebContentsView`，`WindowRole = "browser"`，可聚焦、不进 topmost 组、隐身下仍可操作、捕获保护失败 fail-closed 隐藏。遮蔽式全屏已实现，隐身模式下禁止全屏。
7. **审批（危险操作用户确认卡）延后**，不在本轮实施；切片 2 是只读快照，不触及审批。动作执行阶段是否保留 origin 白名单与确认卡另立决策，本 Note 的风险边界不视为已实现。
8. **已完成的代码**（勿重做）：切片 1 窗口 + 地址栏 + 导航/前进/后退/刷新 + 快捷键 `Ctrl/Command+Shift+B`；`browser/window/`、`browser/ipc/`、`browser/activation/` 子目录聚合；`answra:browser:*` 频道 + preload 转发 + 来源校验；`BrowserWindowApp` 工具栏与全屏按钮。目录结构见下方「涉及范围」。
9. **契约补全（实施第 1 步时确认，2026-11-29）**：
   - `BrowserTabId` 品牌类型与校验放 `packages/shared/src/schema/browser.ts`。原提案写在 `agent/browser/tabs`，但快照 DTO 在 `shared` 且要引用它，而依赖方向是 agent → shared，`shared` 不能反向依赖 agent。
   - 标签条事实单独走 `BrowserTabsState`（`tabId`/`title`/`url`/`loading`/`active`）与 `BrowserChannels.Tabs`，与 `BrowserWindowState` 并列推送；两者都不含页面正文。
   - residency 状态机三种状态都实现为纯函数（可测），但切片 2 的 desktop 只实际产生 `active` / `background`；`suspended` 需释放 `webContents` 且会丢滚动与表单状态，等真实帧数压力出现再启用，本轮不释放。
   - 关闭最后一个标签页等同隐藏窗口，重新打开时新建空白标签；因此 `BrowserTabsState.tabs` 恒非空。
   - 探测输出只含 `title` / `text` / `elements`，URL 由宿主从 `webContents` 读取后单独传入，不信任页面自报地址；元素是否可见由 desktop 的只读脚本判定，agent 只做校验、预算截断与 `ref` 分配。
   - `truncated` 覆盖正文、标题、元素数量与元素标签四处预算；正文按 UTF-16 截断且不切断代理对。
   - 探测脚本属于 desktop 执行细节（页面上下文），放 `browser/cdp/readPageProbeScript.ts`；agent 只负责校验、预算与 `ref` 编号。CDP 绑定同样移入 `cdp/`，origin 提案的 `session/cdpBinding.ts` 不再使用。
   - 切片 2 不给 renderer 新增快照频道：快照是 desktop → agent 能力，由测试接口验证，切片 4 接 worker 时再定帧。
   - 快照 `generation` 在抓取**开始时**自增；导航后迟到的旧结果 generation 更小，由 `isNewerBrowserSnapshot` 丢弃。
   - `packages/desktop` 增加 `jsdom` devDependency（`packages/ui` 已在用），用 jsdom 单测覆盖探测脚本的可见性过滤与元素顺序。
10. **标签条（实施第 4 步时确认，2026-11-29）**：
    - 顶部 DOM chrome 分两行：标签条在上、工具栏在下。`channels/browser.ts` 增加 `BROWSER_TABSTRIP_HEIGHT = 32` 与 `BROWSER_CHROME_HEIGHT = 标签条 + 工具栏`；desktop 原生 view 的 `y` 与可视高度改用 `BROWSER_CHROME_HEIGHT`，renderer 用同一常量设根高，杜绝 CSS 与原生 bounds 各写一份高度。
    - 标签条用 `nav[aria-label="标签页"]` + 普通按钮 `aria-current="page"` 表达活动标签，不声明 `role="tablist"/"tab"`：ARIA tab 语义要求 roving tabindex 与方向键，本轮不交付半成品键盘模型。
    - 单个标签是一行 row（`.browser-tab`）：选中按钮与关闭按钮并列，不把按钮嵌进按钮；关闭按钮的可访问名带标签标题。
    - 新建按钮固定在横向滚动区外，标签数达到 `BROWSER_TAB_MAX_COUNT`（8）时禁用；标签条仅在标签过多时横向滚动且不显示滚动条。
    - 标签文案优先页面标题，其次地址，空白标签显示「新标签页」；最宽 200px，超长省略，不挤掉关闭按钮。

## 问题

切片 1 只交付了「用户能浏览的单标签页窗口」，AI 侧一行未做：既没有快照 DTO 契约，也没有标签页身份，更没有只读页面内容的通道。要让 AI 真正看见页面，必须先有：

- 一个**稳定、有界、可校验**的页面快照 DTO（页面正文只经此进入模型，不进 UI 事实通道）；
- 一个**多标签页的身份与状态机**（否则 AI 不知道读哪个 tab，后续也不知道点哪个 tab）；
- 一个**平台无关的执行端口接口**，让 desktop 用 Electron debugger 实现、agent 只认识接口。

这些前置缺失时直接写 AI 动作，会退化成"AI 猜元素"或"desktop 代执行 Agent 工具"，两者都是已明确禁止的回退。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/schema/browser.ts`（新增）：快照 DTO + zod schema，经 `packages/shared/src/schema/index.ts` 导出。
  - `apps/agent/src/browser/`（新增，按子目录聚合）：`tabs/`（TabId 品牌类型、residency 状态机）、`snapshot/`（有界快照构建）、`ports/`（执行端口接口）、`testing/`（fake port）、`index.ts`（聚合导出）。
  - `apps/agent/src/index.ts`：把 browser 核心的公开契约从 `.` 入口导出，供 desktop 复用（不新增包、不改 `exports`）。
  - `apps/desktop/src/main/browser/window/browserWindowController.ts`：扩展为多 `WebContentsView`，一 tab 一 view，只有 active tab 挂到 `contentView`，窗口 resize 同步 bounds。
  - `apps/desktop/src/main/browser/session/browserSession.ts`（新增）：标签生命周期唯一所有者（标签顺序、驻留、视图挂载、页面事实、快照入口）。
  - `apps/desktop/src/main/browser/cdp/`（新增）：`browserCdpBinding.ts`（attach/detach 单 flight、destroyed 清理）、`readPageProbeScript.ts`（唯一只读探测脚本）。
  - `packages/ui/src/surfaces/BrowserWindowApp.tsx`：标签条（新建/关闭/切换 tab）。
  - `packages/ui/src/surfaces/BrowserWindow.css` + `packages/ui/src/styles/tokens.css`：标签条/标签 row 样式与 `--browser-tab-max-w`。
  - `packages/shared/src/channels/browser.ts` + `bridge.ts` + preload：新增 tabs 相关频道与转发（来源校验沿用现有模式）；chrome 高度常量也落在这里。
- UI/进程/协议/持久化表面：无持久化（切片 2 不写盘）；不改 worker 线协议、不改 Turn/Step、不改 transcript、不改 tool-call 投影。
- 相关 Note：
  - [总提案：内嵌浏览器浮窗面板](./2026-11-29-embedded-browser-panel.md)
  - [原生窗口生命周期与共享策略注册](../../implemented/architecture/2026-10-14-window-surface-lifecycle.md)
  - [Agent 工具系统基础](../../implemented/architecture/2026-11-09-agent-tool-system-foundation.md)
  - [会议场景隐身模式的窗口与捕获边界](../architecture/2026-10-13-comprehensive-stealth-mode.md)

## 影响表面

- **用户行为**：可新建/关闭/切换多个标签页，每个标签独立导航；窗口尺寸变化与全屏切换时页面区域正确重算。
- **Agent 行为**：仅只读——AI 能拿到当前活动 tab 的有界快照（URL、标题、可见文本、元素 ref），**不能点击、填写、执行脚本**。对话里不出现 tool-call 卡片。
- **不触及**：不改 CLI/移动端；不导入 Chrome 登录态；不新增 Agent 工具；不新增 worker 帧；不做审批/权限确认；不做 `evaluate`；不改 WebSearch/WebFetch。

## 模块边界

- `apps/agent/src/browser` 持有：TabId 品牌类型与校验、tab residency 状态机、快照 DTO 的构建与截断、执行端口接口。它不 import Electron/Node/React、不持 `webContents`、不复制窗口状态。
- `apps/desktop/src/main/browser` 持有：BrowserWindow/WebContentsView 生命周期、tab 与 view 的 attach/detach、`webContents.debugger` 的 CDP 物理执行、来源校验 IPC。它实现 `ports/` 接口，不在适配层复制状态机/截断逻辑。
- `packages/shared` 只放跨进程 DTO 与频道常量，不放 Electron 类型与执行逻辑。
- renderer 只画标签条与工具栏，不解析页面内容、不判断 Agent 事件。
- 状态所有权：

| 状态 | 唯一 writer | 何时失效 |
| --- | --- | --- |
| tab 创建/关闭/选中 | desktop `browserSession` | tab 关闭时 |
| residency（active/background/suspended） | desktop `browserSession`，状态机规则来自 `agent/browser/tabs` | tab 关闭或状态迁移 |
| CDP attach / 单 flight | desktop `cdpBinding` | tab 关闭、导航前 detach、destroyed 时清引用 |
| 快照内容 | desktop 从 CDP 只读抓取，按 `agent/browser/snapshot` 规则构建 | 每次抓取生成新 generation，迟到结果按 generation 丢弃 |
| UI 标签条 | renderer，只消费 desktop 推来的 tab 事实 | 切换 tab 时重置 |

## 提案

### 1. 快照 DTO（先立契约）

`packages/shared/src/schema/browser.ts` 定义 `BrowserPageSnapshot`，用 zod schema 校验（与现有 schema DTO 一致）：

```text
BrowserPageSnapshot {
  tabId: TabId            // desktop 分配的品牌 ID
  url: string
  title: string
  text: string            // 可见文本，截断上限（建议 12_000 字符，常量命名带单位）
  elements: readonly BrowserElementRef[]
  truncated: boolean      // text 或 elements 是否触顶
  generation: number      // 单次抓取的失效凭据，单调递增
}
BrowserElementRef { ref: string; tag: string; role?: string; label?: string }
```

- 页面正文**只**经此 DTO 进入模型，不进 `BrowserWindowState`（UI 事实通道保持只含 url/前进后退/loading/fullscreen/error）。
- 截断常量命名带单位与含义，不写魔法值；schema 上界由 shared 统一定义，agent 与 desktop 都引用同一处。
- `generation` 由 desktop 分配、随快照单调递增；agent 消费时丢弃比已见 generation 更旧的快照，防迟到覆盖。

### 2. tab 状态机（`agent/browser/tabs`）

- `TabId` 用品牌类型 + 校验工厂，跨进程不裸传字符串。
- residency：`active`（唯一，挂载可见）/ `background`（保留 webContents，detach）/ `suspended`（释放但可恢复）。首版上限 8。
- 受保护、不被自动回收的状态：可见、操作在途、捕获在途、媒体播放、加载中。
- 状态机是纯函数，单测覆盖非法迁移与上限。

### 3. 执行端口（`agent/browser/ports`）

定义 `BrowserExecutionPort` 接口，**切片 2 只实现只读子集**：

```text
listTabs(): readonly TabDescriptor[]
openTab(url): TabId
closeTab(tabId): void
selectTab(tabId): void
navigate(tabId, url): void
snapshot(tabId): Promise<BrowserPageSnapshot>   // 只读
```

`click` / `fill` / `evaluate` 不在切片 2 的端口里（它们是切片 3，且审批另立决策）。

### 4. 快照构建（`agent/browser/snapshot`）

- 输入是 CDP 返回的 `unknown`，在边界校验一次；收不窄就 fail-closed 报错，不吞。
- 跳过不可见/隐藏/零尺寸元素；`ref` 用稳定递增序号 + 元素描述，不用 XPath（XPath 在页面变化后失效）。
- 只做只读 `Runtime.evaluate`；不做 DOM 修改、不执行页面脚本、不注入内容。
- 页面文本一律当数据，不赋予任何指令权限（提示注入防护）。

### 5. desktop 适配

- 一 tab 一 `WebContentsView`；只把 active view 加入 `contentView`，其他 detach 但保留 `webContents` 与页面状态。
- `setWindowOpenHandler` 把 `target=_blank` 收进本面板新标签页，不弹独立窗口。
- CDP 生命周期（最大风险）：同一 tab 只允许一个 attach/rebind flight；导航前先 detach；`Object has been destroyed` 必须 catch、清引用，**不允许盲目 rebind**；禁止用重试掩盖竞态。

### 6. UI

标签条复用现有控件原语与 token，不新增按钮原语；每个 tab 一个 row 样式，不复制 `SurfaceButton`/`IconButton`。

## 曾考虑的替代方案

- **切片 2 就做 click/fill（动作执行）：** 舍弃。没有快照与 tab 身份时 AI 只能猜元素，且会提前引入审批决策；用户已明确审批延后。快照与 tab 是动作的前置，不能跳。
- **把快照塞进 `BrowserWindowState` 推给 renderer：** 舍弃。UI 事实通道会夹带页面正文，破坏"正文只经 agent 有界快照进入模型"的边界，且 renderer 不该解析页面内容。
- **用 XPath/CSS selector 做元素 ref：** 舍弃。页面一变就失效，且与"ref 由 desktop 在抓取时稳定分配"的所有权冲突；改用递增 ref + 元素描述。
- **`<webview>` guest + CDP：** 舍弃。guest 的 claim/release/rebind 生命周期复杂，已造成崩溃事故；用 `WebContentsView` 把所有权收归 main。
- **CDP 直连用户真实 Chrome profile：** 舍弃。Chrome 136+ 禁止默认 profile 远程调试，且产品形态不是控制用户浏览器。
- **升级到 Electron 44 获取更新 API：** 舍弃。所需 API 在 35 已具备，升级触发捕获保护重验。

## 验收标准

- 可观察结果：
  - 用户能新建至少 3 个 tab、独立导航、切换、关闭；切换后页面状态保留；窗口 resize 与全屏切换后页面区域正确。
  - 通过测试接口能拿到当前活动 tab 的有界快照：含 URL、标题、截断后的可见文本与元素 ref；`truncated` 准确。
  - 快照不出现在 UI 事实通道，对话里不出现 tool-call 卡片。
- 自动化验证：
  - tab 状态机：非法迁移、上限 8、受保护 tab 不被回收。
  - 快照构建：文本/元素截断、隐藏元素跳过、非法 CDP 输入 fail-closed、`generation` 单调递增。
  - CDP 绑定：单 flight attach、导航前 detach、`Object has been destroyed` 时清引用且不 rebind。
  - shared schema 类型检查与 zod 校验往返；`packages/ui` 标签条 mock bridge 契约测试。
- 需要的实机验证：
  - Windows 11 + Electron 35.0.0：多 tab 切换、中文 IME、隐身切换、捕获保护场景下的窗口行为。
  - 中文页面文本的快照截断与元素 ref 在 IME 候选窗下表现。

## 风险

- **CDP 生命周期竞态**仍是最大风险：必须靠单 flight、导航前 detach、destroyed catch 与宿主唯一所有权控制；不能用重试掩盖。
- 快照体积与提示注入：必须截断、页面内容只当数据；后续接模型时仍需在 prompt 边界重申不可信。
- `WebContentsView` 多 view 的 bounds 同步需要实测；首版沿用不透明窗口降低风险。
- 切片 2 不产生用户可见的 AI 行为，验收主要靠测试接口；不要为了让"看起来有 AI"而提前接动作，那会跳过分前置。

## 后续切片与延后项

- 切片 3：动作执行（click/fill）——审批/权限是否保留另立 Note，本切片不预设。
- 切片 4：worker 单向 `browser-context` / `browser-action` 帧 + `agent/src/browser/agent.ts` 接线，把 AI 真正接入对话。
- 延后且未实现：审批确认卡、origin 白名单、`evaluate`、CLI/移动端浏览器、MV3 扩展、Chrome cookie 导入。
