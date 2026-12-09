# Note：Agent 首次调用内置浏览器时静默创建窗口

状态：已实施

## 问题

`BrowserUse` 的第一次工具调用在没有浏览器会话时会走 `open()`：创建窗口、等渲染器就绪、`show()` 并 `focus()`。也就是说，用户只要让 AI 操作一次网页，浏览器窗口就会弹到最前面并抢走焦点，打断正在进行的其他操作。

现有能力只在「用户已经主动藏起来」这一段成立：浏览器面板的关闭按钮走 `closeBrowserWindow` → `controller.close()` → `hide()`，会话和标签保留，后续工具调用不再弹窗。但两条路径都不满足「AI 自己打开时不要打扰用户」：

- 首次调用没有静默创建入口；
- 用户点系统窗口的 X 会销毁会话，下一次任何工具调用（包括 `browser.tabs()` 探活）又会重新弹窗。

## 涉及范围

- 代码/模块：
  - `apps/desktop/src/main/browser/window/browserWindowController.ts`：窗口创建来源、`showOnReady`、`execute` 的静默准备入口。
  - `apps/desktop/src/main/browser/session/tabEntry.ts`：标签 `WebContentsView` 的 `backgroundThrottling`。
  - `apps/desktop/test/browserWindowController.test.ts`：静默创建、用户调出、节流配置的回归测试。
- UI/进程/协议/持久化表面：不改 `BrowserChannels`、`BrowserExecuteCommand`、agent 工具描述或 transcript；只改 desktop main 的窗口可见性决策。
- 相关 Note：
  - [内置浏览器升级提案](../../proposed/feature/2026-12-07-built-in-browser-product-upgrade.md)
  - [内置浏览器改为普通窗口 UI](../../implemented/bug-fix/2026-11-29-browser-normal-window-ui.md)

## 决定

1. **窗口可见性按来源区分。** `execute()` 在会话不存在时调用 `createSessionSilently()`：`createWindow({ show: false })` 创建窗口、补空白标签，但不 `show()`、不 `focus()`。`showOnReady` 记录创建来源，`ready-to-show` 与 `handleReady` 只在 `showOnReady` 为 true 时显示。
2. **用户主动打开才显示。** 浮窗入口、全局快捷键和渲染器 `BrowserChannels.Open` 仍走 `open()`：已存在的隐藏窗口在渲染器就绪后 `show()` 并 `focus()`；窗口尚未就绪时只置 `showOnReady = true`，由 `ready-to-show` 回调负责显示，避免先亮出空白壳。
3. **隐藏窗口保持页面活跃。** 标签 `WebContentsView` 显式设置 `backgroundThrottling: false`，避免隐藏时页面定时器与异步任务被 Chromium 降速，导致截图或等待条件停在旧帧。
4. **不改变关闭语义。** 系统 X 仍然销毁窗口和标签；面板关闭按钮仍然只 `hide()`。本次只解决「AI 首次调用不要弹窗」，会话恢复仍按升级提案的后续阶段处理。

## 影响表面

- **用户可见：** AI 第一次操作网页时浏览器在后台创建，不再弹窗抢焦点；用户想看现场时从浮窗入口或 `Ctrl/Cmd+Shift+B` 打开，标签仍在。
- **Agent 行为：** 工具语义、命令 schema、结果投影和截图注入都不变；`browser.tabs()` 仍能探活，但不再拉起窗口。
- **窗口生命周期：** `showOnReady` 只在创建时写入、在 `closed` 时清零；`open()` 可以把静默创建的窗口转为可见。
- **不触及：** 不引入 headless/offscreen 渲染，不改 profile 分区、CDP 绑定或浏览器 skill。

## 曾考虑的替代方案

- **加一个「AI 操作时显示浏览器」设置开关：** 舍弃。当前默认就应该是「不打扰」，多一个配置面只会增加状态来源；以后确有需要再加开关，默认值仍是隐藏。
- **用 `showInactive()` 显示但不抢焦点：** 舍弃。焦点虽然不丢，窗口仍会出现在用户面前并遮挡内容，不满足「不打断」的目标。
- **需要截图时临时 `show()` 再隐藏：** 舍弃。会闪窗，且截图时序与用户操作互相干扰；先验证隐藏窗口配合 `backgroundThrottling: false` 的截图可靠性。
- **首次弹窗、之后才隐藏：** 舍弃。第一次打扰正是用户反馈的问题。
- **改成 offscreen/headless WebContents：** 舍弃。超出当前 `BrowserWindow` + `WebContentsView` + CDP 架构，标签条与用户现场查看都要重做。

## 验收标准

- 可观察结果：AI 首次调用 `BrowserUse` 后浏览器窗口不出现、不抢焦点；从浮窗入口或快捷键打开时能看到 AI 创建的标签；窗口隐藏期间 AI 仍能导航、读取和关闭标签。
- 自动化验证：`apps/desktop/test/browserWindowController.test.ts`
  - `creates the browser window hidden for agent commands`：`execute` 后触发 ready 与 `handleReady`，`show` / `focus` 均未调用。
  - `shows the agent-created window when the user opens it`：静默创建后 `open()` 会 `show` 并 `focus`。
  - `keeps page timers running while the window stays hidden`：标签 `WebContentsView` 带 `backgroundThrottling: false`。
- 需要的实机验证：Windows 上隐藏窗口里完成一次导航 + `browser.snapshot()` + `browser.screenshot()`，确认截图不是空白或旧帧；再确认浮窗入口能立即调出窗口且标签可用。

## 风险

- `backgroundThrottling: false` 只解除定时器节流，不能保证 Chromium 一定为不可见窗口合成帧；隐藏窗口截图在部分平台仍可能空白，需要实机确认后再决定是否追加 `showInactive` 或合成策略。
- AI 在后台操作时用户看不到现场，透明度下降；浮窗入口与快捷键是唯一的查看方式，入口不明显时需要 UI 侧补提示。
- 静默创建仍会创建真实 `BrowserWindow` 和标签 `WebContentsView`，占用内存；标签上限与销毁策略不变。
- 如果后续给 `open()` 增加其他来源，必须继续区分「用户来源显示」与「Agent 来源隐藏」，不能把 `showOnReady` 省掉。

## 后果与防回退

- `execute()` 不得再通过 `open()` 创建会话；Agent 路径只能走 `createSessionSilently()`。
- `showWhenReady()` 必须同时检查 `showOnReady`，防止静默创建的窗口在 `ready-to-show` 或 renderer 就绪时被意外显示。
- 标签 `WebContentsView` 的 `backgroundThrottling: false` 是隐藏窗口可操作的前提，不要在性能优化时删除。
- 系统 X 仍会销毁标签；如果改为隐藏，需要单独 Note 并更新这里的关闭语义。

## 验证

- `pnpm --filter @answra/desktop test`：66 个测试文件、531 个测试通过（1 跳过），含本次新增的静默创建、用户调出与 `backgroundThrottling` 断言。
- `pnpm --filter @answra/desktop typecheck` 与 biome 检查通过。
- 实机验证（Windows 隐藏窗口截图与调出）尚待执行；在完成前不宣称隐藏窗口截图已可靠。验证步骤：让 AI 打开一个页面并截图，确认图片不是空白/旧帧，再从浮窗入口调出窗口确认标签仍在。
