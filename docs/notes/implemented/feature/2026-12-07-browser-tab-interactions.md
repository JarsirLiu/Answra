# Note：浏览器标签交互补齐（右键菜单、中键关闭、拖拽排序、地址栏）

状态：已实施

## 问题

内置浏览器上一轮只解决了「窗口能不能拖动」，标签本身仍缺少 Chrome 用户的肌肉记忆：

1. **没有右键菜单。** 新建、刷新、复制链接、关闭只能回到工具栏或标签上的小按钮；也没有任何原生菜单入口。
2. **中键不能关标签。** 用 Chrome/Edge 习惯中键点标签会选中它，而不是关闭。
3. **标签不能拖拽排序。** 顺序固定为创建顺序，用户无法把常用标签挪到一起。
4. **地址栏不顺手。** 聚焦不会全选，改网址要先手动全选；按 Esc 或点到别处时，输入框仍保留半截未提交文本。
5. **拖拽区没有回归保护。** 上次 `.browser-tabs` 被误设 `no-drag` 导致窗口拖不动，只能靠人工发现；测试无法覆盖 `-webkit-app-region` 的运行时行为。

## 涉及范围

- `apps/agent/src/browser/tabs/tabLayout.ts`、`apps/agent/src/browser/index.ts`：新增 `moveBrowserTab` 纯规则与 `tab-index-out-of-range` 拒绝原因。
- `packages/shared/src/channels/browser.ts`、`bridge.ts`：`MoveTab` / `ContextMenu` 频道、请求载荷与桥方法。
- `apps/desktop/src/main/browser/session/browserSession.ts`：`moveTab`、`reloadTab`、`getTabUrl`。
- `apps/desktop/src/main/browser/window/browserWindowController.ts`：原生 `Menu` 右键菜单、`moveTab` 转发。
- `apps/desktop/src/main/browser/ipc/browserIpc.ts`、`apps/desktop/src/main/window.ts`、`apps/desktop/src/preload/index.ts`、`answer.ts`：新通道的校验与转发。
- `packages/ui/src/surfaces/BrowserWindowApp.tsx`、`BrowserWindow.css`：中键/右键/拖拽事件、地址栏焦点行为、拖拽反馈与外壳级 drop 兜底。
- 测试：`apps/agent/test/browser/tabLayout.test.ts`、`apps/desktop/test/browserSession.test.ts`、`browserWindowController.test.ts`、`browserIpc.test.ts`、`packages/ui/test/BrowserWindowApp.test.tsx`、`packages/ui/test/browserChromeDrag.test.ts`。
- 相关 Note：
  - [浏览器外壳与可测量 chrome 高度](./2026-12-07-browser-chrome-shell.md)
  - [拆分浏览器会话并收敛 chrome 侧状态来源](../simplification/2026-12-07-browser-session-split-and-chrome-state-sources.md)
  - [内置浏览器产品化差距与分阶段方案](../../proposed/feature/2026-12-07-built-in-browser-product-upgrade.md)

## 决定

- **右键菜单用原生 `Menu`。** 页面是独立 `WebContentsView`，DOM 浮层会被页面盖住；原生菜单不受视图层级影响，也自动跟随系统主题与高 DPI。菜单默认在鼠标位置弹出。
- **菜单项保持最小集：** 新建标签页、重新加载、复制链接、关闭标签页。复制链接只对 `http(s)` 地址启用，新标签页的空地址不可复制；是否可复制统一复用 `parseBrowserUrl`，不在菜单里另写一套 URL 判定。
- **中键关闭只认 `button === 1`。** 左键仍走标签选择，右键走菜单；三者不互相抢占。
- **排序规则留在 agent。** `moveBrowserTab(tabs, tabId, toIndex)` 只改槽位顺序、不改驻留；desktop 的 `moveTab` 只应用结果，不复制状态机。目标下标越界或非整数时拒绝。
- **拖拽用 HTML5 drag events。** `dragstart` 把 tab id 放进 `text/plain`，落点标签调用 `moveBrowserTab`。被拖标签变淡、落点标签用面高亮，不引入新的前景强调色。落到标签条空白处按「移到末尾」处理，和 Chrome 一致；具体标签的 `drop`/`dragover` 阻止冒泡，避免同一次拖放被容器再处理一次。
- **拖拽必须阻止外壳被导航。** 在 `.browser-window-root` 上，只有 `dragTabId !== null` 时 `preventDefault` dragover/drop，防止松手把 tab id 当文本让渲染器导航；普通文本拖进地址栏仍保持默认行为。
- **地址栏按 Chrome 习惯处理焦点：** 聚焦全选；`Esc` 还原当前页面地址并失焦；未提交就失焦同样还原；搜索词开新标签后地址栏回到当前页面地址。输入框内容只有两个来源：用户输入的草稿，或已提交的 `state.url`；页面 URL 变化不得覆盖正在输入的草稿。安全图标跟随已提交 URL，而不是草稿。
- **拖拽区契约测试直接读 CSS。** `-webkit-app-region` 没有 jsdom 运行时语义，测试只锁结构：页签条 `drag`、标签与新建按钮 `no-drag`、滚动容器不得整块 `no-drag`、工具栏 `no-drag`。

## 影响表面

- **用户可见：** 标签右键原生菜单、中键关闭、拖拽排序与落点反馈、地址栏聚焦全选/`Esc` 还原。
- **进程/IPC：** 新增 `BrowserChannels.MoveTab`、`BrowserChannels.ContextMenu`；两者只接受浏览器窗口 sender，并校验 tab id、目标下标与标签上限。
- **共享契约：** `moveBrowserTab`、`showBrowserTabMenu` 进入 `DesktopBridge`。
- **持久化：** 无。标签顺序不落盘，关闭窗口后仍从空白新标签页开始。
- **安全边界：** 菜单只操作本地标签与剪贴板，不向页面注入脚本；复制链接只接受 `http(s)`，不复制 `data:` 新标签页地址。

## 曾考虑的替代方案

- **DOM 自绘右键菜单：** 舍弃。页面 view 会盖住 DOM 浮层，只能靠隐藏页面或额外窗口让位，交互和层级都更复杂。
- **在 desktop 里直接写排序逻辑：** 舍弃。标签顺序属于驻留状态机的一部分，复制到 desktop 会与 agent 的标签规则产生第二套事实。
- **用指针事件自绘拖拽排序：** 舍弃。需要自己处理吸附、滚动与落点判定；HTML5 drag events 已足够覆盖标签条内部排序。
- **地址栏 `Esc` 只清空输入：** 舍弃。Chrome 的行为是还原当前网址，清空会让用户误以为当前页面没有地址。
- **把拖拽区约定写进注释：** 舍弃。上次已经因缺少测试回退过一次；直接断言 CSS 结构成本更低。

## 后果与防回退

- 正面：常用标签操作齐全，标签顺序可整理；地址栏行为与主流浏览器一致；拖拽区不再只能靠人工验收。
- 代价：标签拖拽依赖 HTML5 drag events，移动端/触屏不适用；排序不持久化，重启后回到创建顺序。
- 防回退：
  - 标签右键菜单必须走主进程原生 `Menu`，不得改成会被页面 view 覆盖的 DOM 浮层。
  - 排序规则只能加在 `apps/agent/src/browser/tabs/tabLayout.ts`；desktop 不得新增第二套顺序判断。
  - `.browser-tabs` 不得重新加 `-webkit-app-region: no-drag`；需要修改时同步更新 `packages/ui/test/browserChromeDrag.test.ts`。
  - 标签拖拽的根级、标签条容器与标签 `preventDefault` 都必须以 `dragTabId !== null` 为条件，不能无条件吞掉所有 drop，否则外部链接拖到标签/地址栏的默认行为会失效。
  - 标签的 `drop`/`dragover` 必须 `stopPropagation`，否则一次拖放会先按目标下标、再按「移到末尾」移动两次。
  - 拖拽结束的出口（`dragEnd`、标签落点、标签条空白落点、外壳兜底）必须共用同一个重置入口，不能各写一套 `setDragTabId(null)`。
  - 地址栏不得新增「`state.url` 变化时写输入框」的 effect；草稿只在用户输入时写，失焦/Esc/提交回到已提交地址。
  - 安全图标不得从地址栏草稿推导，只能读已提交 URL。

## 验证

- `pnpm --filter @answra/agent exec vitest run test/browser/tabLayout.test.ts`：17 个测试通过。
  - 前后移动标签保持驻留不变；原位移动是 no-op；未知标签、负数、小数与越界下标被拒绝。
- `pnpm --filter @answra/desktop exec vitest run test/browserSession.test.ts test/browserWindowController.test.ts test/browserIpc.test.ts test/newTabPage.test.ts test/preloadAnswerBrowserBridge.test.ts`：48 个测试通过。
  - 排序不移交活动视图；右键刷新作用于被点标签而不是活动标签；`getTabUrl` 对新标签页返回空串。
  - 原生菜单项顺序与文案固定，复制链接写入剪贴板；菜单在浏览器窗口鼠标位置弹出。
  - IPC 只接受浏览器窗口的 `MoveTab` / `ContextMenu`，拒绝非法下标、非整数下标与非法 tab id。
- `pnpm --filter @answra/ui exec vitest run test/BrowserWindowApp.test.tsx test/browserChromeDrag.test.ts`：23 个测试通过。
  - 中键关闭、右键菜单、拖拽落到目标下标（只移动一次）、拖到标签条空白处移到末尾；地址栏聚焦全选、`Esc` 还原、页面 URL 变化不覆盖草稿。
  - 锁图标跟随已提交 URL；CSS 结构断言覆盖拖拽区契约。
- `pnpm --filter @answra/shared typecheck`、`@answra/agent`、`@answra/ui`、`@answra/desktop` 均通过。
