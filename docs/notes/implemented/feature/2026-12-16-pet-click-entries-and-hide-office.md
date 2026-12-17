# Note：桌宠改为点击展开功能入口并暂时屏蔽办公区

状态：已实施

## 问题

桌宠阶段⑥把六个功能入口放在浅弧里，鼠标悬浮宠物 150ms 就自动展开。Windows 11 实机使用时出现以下产品问题：

1. 鼠标扫过桌宠上方就会弹出入口弧，误触严重；用户希望必须**点击桌宠**才展开功能入口。
2. 办公区 2.5D 预览的产品形态不对：目前只有固定三个模式工位，没有形成“按会话查看”的价值，先不暴露入口。
3. 宠物本体是 `-webkit-app-region: drag` 拖动区，点击会拖动而不会触发动作；需要明确：**点击桌宠打开功能入口**，右下角对话图标快捷打开当前会话。
4. 入口弧里的「对话」不能因为右下角图标而删除：图标是快捷入口，功能入口列表必须保持完整（对话/答题/面试/浏览器/设置）。
5. 点击宠物展开入口时按钮会闪一下：透明浮层在打开时重复 `setBounds` 清掉绘制表面、隐藏前未清空 renderer 旧视图，且按钮挂载时自带从透明/缩放的入场动画，三者叠加产生重绘与重播。

## 涉及范围

- 代码：
  - `packages/shared/src/channels/pet.ts`、`packages/shared/src/bridge.ts`、`packages/shared/src/index.ts`：新增 `entries` 动作与 `Drag` 通道，入口弧宽度改为 5 个入口，删除悬停展开延迟常量。
  - `packages/ui/src/pet/petEntries.ts`、`PetEntryFan.tsx`、`PetWindowApp.tsx`、`PetWindow.css`、`PetOverlay.css`：功能入口为对话/答题/面试/浏览器/设置；点击宠物发 `entries`、右下角图标发 `chat`；角色本体改为可点击按钮并通过 4px 位移阈值区分拖动；入口移除挂载动画。
  - `apps/desktop/src/main/pet/petWindowController.ts`、`petOverlayController.ts`、`petService.ts`、`petActionRouter.ts`、`petMenu.ts`、`petIpc.ts`、`apps/desktop/src/main/window.ts`、`apps/desktop/src/preload/index.ts`：main 唯一持有入口展开、浮层挂载与拖窗状态；移除悬浮展开与右键「办公室视图」；宠物启动即预热常驻的透明浮层窗口，点击入口只 `update` 视图不再反复 `show/hide`；浮层只改变化后的 bounds；拖动由 main 按系统光标 16ms 轮询移动。
- 测试：`packages/shared/test/petActions.test.ts`、`petSpeech.test.ts`、`packages/ui/test/PetWindowApp.test.tsx`、`PetOverlayApp.test.tsx`、`browser/petLayout.browser.test.tsx`、`apps/desktop/test/petWindowController.test.ts`、`petOverlayController.test.ts`、`petIpc.test.ts`、`petActionRouter.test.ts`。
- 文档：[桌宠领域分层与办公室场景](../../proposed/architecture/2026-12-14-pet-domain-boundaries-and-office.md)、[桌面形象与工作状态桌宠](../../../roadmap/items/RM-0007-desktop-pet-state-avatar.md)。
- 不变：入口点击后的面板/截图/面试/浏览器/设置路由、`usePetFocus` 的模式切换、气泡来源与展示、答题与面试固定工位、`PetOffice` 与办公室资产代码。

## 决定

1. **暂时屏蔽办公区。** 入口弧不再包含「办公区」，右键菜单删除「办公室视图」勾选项；`PetOffice`、办公室图片资产、`layout: "office"` 契约与测试保留但不可从 UI 到达，`layout` 仍从 `single` 启动且不持久化。以后要做正式办公室再按产品决策恢复入口并另开 Note。
2. **入口弧保留完整功能清单。** `PET_ENTRIES` 固定为「对话 / 答题 / 面试 / 浏览器 / 设置」五项，按固定顺序单层浅弧排开，抬升 `[0, 6, 10, 6, 0]`；入口弧宽度与命中矩形同步改为 `226px`（5×42 + 4×4）。
3. **入口展开改为点击。** 点击宠物本体（或上方状态标签）发送 `{ type: "entries" }`，由 main `petService` 识别为 `entries` 分支并切换 `entriesOpen`；不再有悬浮展开和 `150ms` 打开延迟。main 仍负责光标离开宠物与入口区域后的 `200ms` 自动收起，入口点击、右键菜单与 Esc 也会收起浮层。
4. **对话同时保留入口与右下角快捷图标。** 入口列表里的「对话」发送 `{ type: "chat" }` 打开当前会话；右下角图标同样发送 `{ type: "chat" }`，沿用 `usePetFocus` 的 `openChat → handleModeChange("conversation")`，不改变 `useChatSessions` 持有的 `activeConversationId`。图标是快捷方式，不是功能列表的替代品。
5. **保留拖动但去掉原生拖动区。** 角色本体不再使用 `-webkit-app-region: drag`（拖动区会吃掉点击），改为真实按钮承载：pointerdown/pointermove 位移达到 `4px` 才发送 `setPetDragging(true)`，main 轮询系统光标移动窗口，pointerup/pointercancel/失去指针捕获/组件卸载都发送 `setPetDragging(false)` 并持久化位置；阈值内抬起触发 `entries`，拖动后的尾随 click 被抑制，下一次 pointerdown 清空抑制标志。按钮同时支持右键菜单。
6. **消除入口闪现。**
   - 入口按钮不再带从透明/缩放启动的挂载动画与 `order` 延迟，点击后立即以最终状态出现；悬停/按下的 `transition` 保留。动画在透明浮层每次重新挂载时都从不可见开始，被实机感知为“闪一下”。
   - `petOverlayController.positionWindow` 只在目标 bounds 与已应用 bounds 不同时调用 `setBounds`；同一位置重复 `setBounds` 会清掉透明窗口绘制表面并闪烁。因此展开入口时若浮层已因气泡可见，`syncOverlay` 的 `position` 不再触发重绘。首次显示前仍必须显式 `setBounds`（不把 `BrowserWindow` 构造参数里的 x/y 当作已生效位置），否则 Windows 会把浮层留在系统默认位置，点击宠物后入口跑到屏幕中间。
   - 入口浮层与气泡已经在独立 `pet-overlay` 窗口（480×280，与宠物 128×156 窗口完全分离），但此前每次点击仍会让 main 清空视图并 `hide()`/`showInactive()` 原生窗口；renderer 尚未应用新视图时窗口已显示，透明原生窗口的重显与下一帧绘入被感知为“闪一下”。现在宠物启动（`handleReady`）就挂载并预热这个透明、默认穿透的浮层窗口，开启期间常驻可见；点击宠物只切换 `PetOverlayView` 内容，原生窗口不创建、不 `show/hide`、不改 bounds。只有关闭宠物、切到办公室等生命周期才 `hide()` 原生窗口，同时 `backgroundThrottling: false` 保证内容更新不被隐藏节流。
7. **上下文/外观保持。** 入口弧与气泡仍在独立 `pet-overlay` 浮层，宠物窗口尺寸与穿透由 main 维护；气泡位置、文本投影与生命周期不变。

## 影响表面

- 用户可见：点击宠物本体或状态标签展开五个功能入口（对话/答题/面试/浏览器/设置），鼠标悬浮不再自动弹出，入口直接出现不闪烁；右下角对话图标仍可快捷打开当前选中的会话；宠物本体支持点击与拖动；办公区入口和右键「办公室视图」从 UI 移除。
- 窗口与协议：新增 `PetAction { type: "entries" }` 与 `PetChannels.Drag`；`PET_ENTRY_OPEN_DELAY_MS` 删除，`PET_ENTRY_FAN_WIDTH` 变为 226；`DesktopBridge` 新增 `setPetDragging`。main 仍独占入口展开状态、两窗穿透与拖动位置轮询。
- 持久化：拖动仍复用既有 `pet/state.json` 坐标防抖写入，不新增字段；`layout` 仍不持久化。
- 隐私与性能：未新增自由文本传输；入口展开/收起不改变窗口尺寸，角色不重绘；入口无挂载动画、浮层位置未变时不调用原生 `setBounds`，点击也不反复显示/隐藏原生窗口；拖动期间 main 以 16ms 轮询系统光标，释放即停。代价是多一个常驻透明置顶浮层窗口参与合成，与既有双窗口方案一致。
- 屏蔽而非删除：`PetOffice`、办公室资产与 `layout: "office"` 契约保留但 UI 不可达，后续恢复需重新评审产品形态。

## 曾考虑的替代方案

- **保留悬浮但延长打开延迟：** 舍弃。鼠标移入不再是用户明确意图，延迟只能减少误触，不能把“点击才展开”变成确定的交互模型。
- **只靠右下角对话图标、删掉入口列表里的「对话」：** 舍弃。用户明确要求功能入口完整，图标只是快捷方式；两者同时保留，动作同为 `chat`。
- **继续用原生拖动区，只给入口加一个小按钮：** 舍弃。`-webkit-app-region: drag` 会忽略其区域内的 pointer/click 事件，宠物本体无法同时点击；加一个局部可点区会让“点宠物”变成“点某个小区域”，不满足用户预期。
- **把点击展开也交给 renderer / `PetActionForwarded`：** 舍弃。`entriesOpen` 与浮层显隐由 main 唯一持有；让 main renderer 再回写会制造第二个写者和往返延迟。因此 `entries` 在 `petService` 直接切换，与入口点击/Esc 的 main 收口一致。
- **保留入口入场动画、只调整时长或延迟：** 舍弃。动画从 `opacity: 0` / `scale(0.6)` 开始，每次浮层视图重新挂载都会重播，在透明置顶窗口上就是视觉闪一下；入口直接出现更稳定。
- **每次点击仍清空视图并 `show/hide` 原生浮层，用 `setTimeout` 等 renderer 画完：** 舍弃。固定延时不可靠且透明窗口重显本身会闪；改为宠物启动即预热并常驻透明穿透浮层，点击只更新 DOM 视图。首次定位仍在 `showInactive` 前显式 `setBounds`，不依赖构造参数。
- **彻底删除办公室代码与资产：** 舍弃。本轮是“先屏蔽”，资产是生成产物，保留供后续正式办公室方案复用；删除会丢失历史实现并迫使未来重新出图。
- **把办公区入口移到设置页：** 舍弃。当前产品形态未定，任何可见入口都会继续暴露未收口预览；等方案明确再恢复。
- **用全局鼠标按钮轮询拖动：** 舍弃。Electron 没有可靠的跨窗口鼠标抬起查询；renderer pointer capture + main 光标轮询已经能区分点击与拖动，并把窗口移动/边界处理留在 main。

## 后果与防回退

- 办公区当前只能通过内部测试或未来代码调用 `layout: "office"` 到达；用户界面没有路径。若未来恢复，必须重新加回入口或菜单，并同步 Note/RM-0007，不要静默把 `PetOffice` 重新挂到可见入口。
- 入口弧为 5 个入口，`PET_ENTRY_FAN_WIDTH`（226）、命中矩形、贴边偏移与浏览器布局测试必须同步；只改 CSS 或只改常量都会让点击命中与视觉错位。不要把「对话」从 `PET_ENTRIES` 删除。
- 浮层不要恢复入口挂载动画；不要在点击/收起入口时隐藏或重建原生浮层窗口（应只 `update` 视图），否则透明窗口重显会再次闪一下；也不要恢复无条件 `setBounds`。同时不能因为“构造参数传了坐标”就跳过首次 `setBounds`，否则入口会出现在屏幕中间。
- 宠物本体现在依赖 pointer capture 与 `Drag` 通道完成拖动；后续不要把 `-webkit-app-region: drag` 加回角色本体，否则点击展开入口会再次失效。真实 Windows 11 上仍需复验非激活窗口点击、拖动与穿透。
- 拖动尾随 click 必须被抑制，但不能吞掉下一次正常点击：每次 pointerdown 都会清空抑制标志，只有拖动后的那次 click 会被消费。
- 对话入口与右下角图标都只发 `chat`，不会重置当前聊天会话；若以后 `usePetFocus` 或 `useChatSessions` 改变会话选择规则，需保持“打开当前会话”这个语义。

## 验证

- `packages/shared/test/petActions.test.ts`：`entries` 动作通过类型守卫；`petSpeech.test.ts` 更新 5 入口弧宽度 226、贴边偏移与命中矩形。
- `packages/ui/test/PetWindowApp.test.tsx`：点击宠物/状态标签发 `entries`、右下角对话图标发 `chat`、右键菜单带主 actor；入口列表为对话/答题/面试/浏览器/设置；4px 阈值内点击生效，超过阈值发 `setPetDragging(true/false)` 且尾随 click 被抑制；指针取消或失去捕获同样收口拖动；双击不触发截图。
- `packages/ui/test/PetOverlayApp.test.tsx` 与 `browser/petLayout.browser.test.tsx`：五个功能入口顺序与动作、真实 Chromium 浅弧/不重叠/贴边平移与气泡位置；断言入口 `animation-name` 为 `none`，展开入口时气泡保持 244px 宽并上移让出浅弧。
- `apps/desktop/test/petWindowController.test.ts`：`prewarms one detached overlay window and only updates its view on click` 断言宠物 ready 即 `show` 空视图浮层一次，之后点击/收起只 `update`、不调用 `show/hide` 且不 resize 宠物窗口；悬浮不再自动展开；光标移到入口弧才把浮层切为可点击；离开后 200ms 只清空入口内容且不隐藏浮层；宽限期间窗口移动后收起按新锚点重算；气泡与入口弧同时可见时按更宽的气泡夹取贴边偏移；拖动按光标移动窗口并在释放后持久化；开始拖动收起已打开入口；进入办公室才 `hide()` 浮层。
- `apps/desktop/test/petOverlayController.test.ts`：浮层只按 ready 握手显示，首次显示前在 `showInactive` 之前显式 `setBounds` 到角色附近（夹具模拟系统默认位置）；同一位置重复同步不调用 `setBounds`；`hide()` 前推送空视图；关闭 `backgroundThrottling`。
- `apps/desktop/test/petIpc.test.ts`：`Drag` 只接受 pet 窗口布尔载荷并转发。
- `apps/desktop/test/petActionRouter.test.ts`：`entries` 路由到 main 入口切换分支，其余动作照常转发。
- 完成后运行 `pnpm verify`、`pnpm notes:check`、`pnpm roadmap:check`。真实 Windows 11 实机点击/拖动/误触/入口不闪待用户复验。
