# Note：桌宠拖动贴边不再闪烁并允许部分移出屏幕

状态：已实施

## 问题

用户实测把桌宠拖到屏幕边缘时出现两个问题：

1. 拖到边缘时桌宠持续闪烁，停住不再拖动后恢复正常。
2. 旧版“防跑出屏幕”把整个 `128×156` 窗口夹进显示器 `workArea`（还排除了任务栏），而角色本体在窗口内有透明边距，导致桌宠贴不到屏幕边缘，和边缘之间留出大块空隙。用户明确要求：允许桌宠部分移出屏幕、贴住或越过边缘，只防止完全跑出屏幕，至少保留 20% 的区域可见并可拖回。

## 涉及范围

- 代码：
  - `apps/desktop/src/main/windowLayout.ts`：新增 `clampWindowBoundsKeepingVisibleArea`
  - `apps/desktop/src/main/pet/petWindowController.ts`：`PET_CHARACTER_BOX`、`PET_MIN_VISIBLE_RATIO`、`clampPetBoundsToDisplay` 与拖动/外部移窗/初始位置调用点
- 测试：
  - `apps/desktop/test/windowLayout.test.ts`
  - `apps/desktop/test/petWindowController.test.ts`
  - `packages/ui/test/browser/petLayout.browser.test.tsx`
- 文档：本 Note、[桌宠领域分层与办公室场景](../../proposed/architecture/2026-12-14-pet-domain-boundaries-and-office.md)、[桌面形象与工作状态桌宠](../../../roadmap/items/RM-0007-desktop-pet-state-avatar.md)
- 不变：拖动的 4px 阈值、`Drag` 通道、16ms 系统光标轮询、独立浮层定位、入口与气泡契约；`.pet-character-button` 的几何与交互。

## 根因

### 贴边闪烁

- 拖动轮询 `moveWindowWithCursor` 直接按“光标 − 抓取偏移”调用 `setPosition(x, y)`，不检查边界；光标位于屏幕边缘时，它每 16ms 继续请求越界坐标。
- 宠物窗口的 `move` 事件监听里又有一份兜底钳制：发现 `bounds` 不在 `screen.getDisplayMatching(bounds).workArea` 内就立刻 `setPosition(clamped.x, clamped.y)`。这份钳制还会调用 `position = anchorFromBounds(created.getBounds())`、`host.overlay.position(position)` 与 `syncOverlay(position)`。
- 两个写者因此每帧互相推拉：拖动轮询把窗口推到合法范围外，`move` 监听把它拉回边缘，随之触发的下一次 `move` 又更新浮层锚点；透明宠物窗口与浮层因此持续在两个位置之间重绘，表现为贴边一直闪烁。它只在拖动中光标越界时出现，松手停掉 16ms 轮询后即消失。
- 旧 `move` 兜底还受 `!speechVisible() && !entriesOpen` 限制：气泡可见时拖动可以把宠物拖出工作区；另外启动时已保存位置固定按主屏工作区钳制，副屏位置会被拉回主屏。

### 整窗留在工作区造成大块空隙

- `clampWindowBoundsToWorkArea` 把整个窗口矩形夹进显示器 `workArea`，桌宠无法贴边或部分出屏。
- 角色可点击/可拖拽的按钮只占窗口内一块固定矩形（`.pet-character-button` 为 `16,42` 起 `96×96`），其余是透明边距；按整窗钳制既过度限制了贴边，也不能表达“至少留下 20% 可抓回”的产品要求。

## 决定

1. **以显示器 `bounds` 为边界，允许部分移出。** 桌宠不再使用排除任务栏的 `workArea`，改用 `screen.getDisplayMatching(bounds).bounds`；允许贴边、压住任务栏或部分出屏，只防止完全跑出屏幕。
2. **按角色按钮区域计算至少保留 20% 面积。** `single` 布局的保护区域是窗口内 `(16,42)` 起 `96×96` 的 `PET_CHARACTER_BOX`（与 CSS `.pet-character-button` 一致）；`office` 按整窗算。`clampWindowBoundsKeepingVisibleArea` 要求保护区域与显示器 `bounds` 的交集面积至少为保护区域面积的 `minVisibleRatio`（桌宠为 0.2），向上取整到像素：
   - 单边出屏时宽或高最多移出约 80%：`96×96` 至少保留 `20px` 条带（`20×96 = 1920 ≥ 1844`）；
   - 角落两轴同时出屏时按等比例放大可见宽高，`96×96` 最小保留 `43×43px`（`1849 ≥ 1844`，约 20.1%）。
3. **拖动在发出坐标前先钳制。** `moveWindowWithCursor` 先用 `clampPetBoundsToDisplay` 把基于光标的目标矩形钳到合法范围，再与当前 `bounds` 比较；位置没变就直接返回，不调用 `setPosition`。光标继续停在屏幕外时窗口保持静止，不产生无意义的移动事件。
4. **`move` 监听只做外部移窗兜底。** 保留对非拖动来源（系统或显示器变化）的合法范围钳制，但去掉 `!speechVisible() && !entriesOpen` 限制；拖动发出的坐标已经合法，`move` 兜底不会再触发 `setPosition`，两者不再形成回推循环。
5. **初始位置按所在显示器钳制。** 已保存位置用同一 `clampPetBoundsToDisplay` 按 `screen.getDisplayMatching` 所在显示器夹取，允许保留原来的半出屏位置，同时防止完全丢失；副屏上的桌宠重启后不会被拉回主屏。

## 修复

- `windowLayout.ts` 新增纯函数 `clampWindowBoundsKeepingVisibleArea(bounds, keep, visibleArea, minVisibleRatio)`：单边越界按最小宽/高条带钳制，角落越界按面积缺口等比例放大两轴并逐像素补齐到 `ceil(keepWidth × keepHeight × ratio)`；当显示器小于保护区域时退回 `clampWindowBoundsToWorkArea`。
- `petWindowController.ts` 新增 `PET_CHARACTER_BOX`、`PET_MIN_VISIBLE_RATIO` 与私有 `clampPetBoundsToDisplay`，统一封装“取所在显示器 `bounds` + 按布局选保护区域 + 面积钳制”，供拖动、`move` 兜底与初始位置共用。
- `moveWindowWithCursor` 改为先钳制再比较并 `setPosition`；`move` 监听删除 `speechVisible()` 分支与随之无消费者的 `speechVisible` 辅助函数，外部移窗越界时仍会拉回并更新锚点与位置持久化。
- `resolveInitialBounds` 不再按主屏 `workArea` 钳制已保存坐标，改用 `clampPetBoundsToDisplay`。

## 曾考虑的替代方案

- **继续把整个窗口钳在显示器 `workArea` 内：** 舍弃。这是用户明确否决的旧行为，桌宠贴不到边缘、与屏幕边缘留出透明边距造成的大块空隙，也无法满足“允许部分移出”。
- **只按宽高各自保留 20% 判断（而非面积）：** 舍弃。单边时二者一致，但角落时要求宽高各留 20% 会导致两轴同时过度回拉；面积语义下角落只保留约 `43×43px`，更接近“至少 20% 可见面积”的直观含义。
- **允许无限移出、松手后钳回：** 舍弃。拖动过程中宠物可能完全离开屏幕，用户会失去鼠标下的目标；必须在发出坐标前就保留可抓回区域。
- **只给 `move` 监听加 200ms 防抖或拖动期间跳过更新：** 舍弃。拖动期间窗口仍会反复越界后跳到边界，视觉上依旧抖动，只是频率降低；根因是拖动轮询不断提出越界请求。
- **在 `move` 监听里判断 `dragTimer !== undefined` 就跳过钳制：** 舍弃。多写一个条件能消掉当前闪烁，但拖动本身仍能把宠物拖出屏幕，也把“合法位置”的判断分散成两处。应在拖动发出坐标前就钳制，兜底保持无条件生效。
- **恢复原生 `-webkit-app-region: drag` 让系统处理边界：** 舍弃。原生拖动区会吞掉点击事件，破坏点击展开功能入口；此前已因此改为按钮 + 指针事件 + main 光标轮询。
- **删除 `move` 监听里的钳制，只保留拖动内钳制：** 舍弃。系统或显示器变化仍可能让窗口落在合法范围外；拖动坐标合法后 `move` 兜底不会再触发，保留成本低且覆盖外部移窗。

## 后果与防回退

- 拖动贴边时宠物停在“角色按钮仍保留 20% 可见面积”的边界，不再出现 16ms 级别的往返 `setPosition`；浮层锚点稳定，闪烁消失。代价是光标可以继续移出屏幕而宠物不跟随，这是保留可抓回区域的预期行为。
- 拖动钳制、`move` 兜底与初始位置必须继续共用 `clampPetBoundsToDisplay`（同一套显示器 `bounds` + 保护区域 + 面积规则）；后续不要在拖动轮询里绕过钳制先发越界坐标，不要恢复 `!speechVisible() && !entriesOpen` 条件，也不要改回整窗 `workArea` 钳制。
- `PET_CHARACTER_BOX` 必须与 `PetWindow.css` 的 `.pet-character-button` 几何一致；浏览器布局测试会断言两者，CSS 改动需同步常量。
- 初始位置不再强行拉回主屏；副屏断开或分辨率变化时由 `screen.getDisplayMatching` 返回最近显示器的 `bounds` 兜底，真实多显示器恢复仍需实机复验。

## 验证

- `apps/desktop/test/windowLayout.test.ts` 新增 `partial visibility clamp`：合法位置不动；单边出屏时 `keep` 100×80 按 20% 面积保留 `20px` 条带（右侧钳到 `x=760`、左侧钳到 `x=-100`）；角落等比例放大为 `45×36px`（`1620px²`，左上 `{-75,-54}`、右下 `{735,554}`）。
- `apps/desktop/test/petWindowController.test.ts` 更新/新增：
  - `lets a drag reach the screen edge while keeping 20% of the character on screen`：拖到屏幕边缘为 `735,519`，角落为 `741,515`（角色按钮保留 `43×43px`）；继续超界并触发 `move` 监听后 4 个 16ms 周期内不再 `setPosition`；从屏外拖回为 `556,340`；反向拖出左上角为 `-69,-95` 且不再回推。
  - `clamps an externally moved pet back to the visible boundary even while speech is visible`：气泡可见时外部移窗越下边界钳到 `100,538`（保留 `20px` 高）；只横向部分出屏（`x=-30`）且纵向完整时不再强行拉回。
  - `keeps a saved position on a secondary display instead of clamping it onto the primary`：副屏保存位置 `1500,500` 原样保留。
- `packages/ui/test/browser/petLayout.browser.test.tsx` 新增 `.pet-character-button` 几何断言：`left≈16`、`top≈42`、`96×96`，锁定主进程常量与 CSS 的一致性。
- 定向执行 `pnpm --filter @answra/desktop exec vitest run test/windowLayout.test.ts test/petWindowController.test.ts`（31 项通过）、`pnpm --filter @answra/ui test:layout -- petLayout.browser.test.tsx`（6 项通过）与改动文件 biome 检查通过。真实 Windows 11 贴边拖动、角落保留比例、从屏外拖回与多屏恢复待用户实机复验。
