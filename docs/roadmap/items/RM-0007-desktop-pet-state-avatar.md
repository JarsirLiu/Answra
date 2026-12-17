---
id: RM-0007
title: "桌面形象与工作状态桌宠"
status: in-progress
parent: null
depends: []
milestone:
ref: docs/notes/proposed/feature/2026-12-14-desktop-pet-state-avatar.md
updated: 2026-12-16
shipped: []
external: null
---

## 目标

在不打开面板的情况下，用桌面上的常驻形象表达助手的空闲、监听、思考、执行工具、回复、完成、出错和离线状态，并提供打开对话、截图提问等轻入口。

## 进展

- [x] P0：pet 窗口、状态派生与发布、一套内置形象（生成位图帧、每状态 2~3 帧的眨眼/打字/写字/口型循环）、单击打开/右键菜单/拖动、位置记忆、设置开关、捕获保护、截图排除与托盘；设置页只保留开关，双击不再触发截图（2026-12-14 调整）
- [x] 办公室阶段①：活动事实收敛到 `packages/ui/src/session/activityFacts.ts`，聊天/答题/面试各自发布，桌宠只订阅并聚合主 actor；删除面板 `onActivity` 回调链
- [x] 办公室阶段②：`PetActorReport` / `PetScene` / `Actor` 契约替换单 actor 契约；主进程 `actorRegistry` 按 `actorId` 盖 revision 并聚合 `1 actor : N conversations`；renderer 新增占用声明、report join、场景 reducer；`petService` 退回接线
- [x] 办公室阶段③：`Speak` / `Speech` 频道、`PetSpeechDraft` / `PetSpeech` 契约；`toBubbleText` 投影与 per-actor 200ms 节流；main 盖章 revision；`single` 气泡改由独立浮层显示并在 9s 后收起，宠物窗口不 resize、角色不漂移，`office` 气泡仍由宠物窗口画；2026-12-16 修正气泡位置与截断方向——入口收起时贴近宠物头顶（`bottom: 164px`），长文本保留末尾 140 字并自动滚到底部，不再只显示开头
- [ ] 办公室阶段⑤视觉预览（已可看，未收口；2026-12-16 起入口暂时屏蔽，`PetOffice`、资产与 `layout` 契约保留但 UI 不可达）：`PetOffice` 为 2.5D 两级视图——进入先是三个办公区的概览卡片（按 `mode` 分组，列出每个 bot 的名字 + 状态灯 + 状态，空区显示暂无助手），点卡片镜头推近到该办公区特写；特写复用生成房间剖面图 `office/room-*.png` 与透明桌子 `office/desk.png`，每个 actor 一桌（猫在桌后、状态灯 + 名牌 + 多会话角标），空位保留空桌椅，左上角返回概览、右上角收起回 `single`。预览不复用 `office.json` 槽位资产、`layout` 未持久化，正式办公室仍需资产槽位、锚点迁移与性能采样器
- [x] 办公室阶段⑥：桌宠悬浮单层扇形功能入口——六个入口（对话/答题/面试/办公区/浏览器/设置）按固定顺序沿浅弧一层排开（约 42×46、间隔 4px、抬升 `[0,6,10,10,6,0]`），150ms 悬浮展开、200ms 移出/入口点击/Esc 收起，单击宠物只打开对话，双击不截图；气泡与入口弧移到独立 `pet-overlay` 浮层（固定 480×280、只显隐/平移、从不 resize），宠物窗口 `single` 恒 128×156、`office` 恒 520×360，展开入口时猫零重绘；悬浮命中、150/200ms 状态机与两窗鼠标穿透由 main 唯一所有（40ms 轮询系统光标、命中宠物盒或入口弧），renderer 只投影 `PetOverlayView` 并回传按钮动作，Esc 与入口动作都经 main 收起；贴边只用 `petEntryFanLayout` / `petSpeechLayout` 算出 `contentShiftX` 平移浮层内容，宠物本体不动；`office` 态隐藏浮层、气泡仍由宠物窗口画。原同窗口扩窗方案因透明窗口 `setBounds` 重绘导致猫闪动已废弃，`SetEntriesOpen` / `Frame` / `Cursor` 三条通道一并删除。另修入口只开面板不切模式导致面试落到「面试分身」占位页的缺陷（`usePetFocus` 改走模式切换）。自动化测试覆盖浮层几何、main 状态机、固定窗口零 resize 与真实 Chromium 布局回归；Windows 11 实机复验（悬浮 / 入口点击 / 气泡 / Esc / 办公室 / 零闪动 / 面试入口）已通过；顶部贴边纵向补偿待做
- [x] 桌宠入口收口（2026-12-16）：按用户复验调整，不再悬浮自动展开入口；点击宠物/状态标签由 main 切换 `entries`，右下角对话图标直接打开当前会话，入口弧保留「对话/答题/面试/浏览器/设置」五项（宽 226px，浅弧 `[0,6,10,6,0]`）；办公区入口与右键「办公室视图」暂停，`PetOffice`、资产与 `layout` 契约保留但 UI 不可达；角色按钮用 4px 阈值区分点击与拖动，经 `Drag` 通道由 main 16ms 轮询光标挪窗；移除入口挂载动画、相同位置不再重复 `setBounds`、首次显示显式定位、宠物启动即预热常驻透明浮层且点击只更新内容不 re-show/hide 原生窗口以修复入口闪现与位置错乱；自动化测试更新，Windows 11 实机点击/拖动/误触复验待用户确认
- [ ] 办公室阶段④：单击工位 `focus` 生效后的多会话原生菜单（1 会话直进、≥2 弹菜单、0 会话回落）
- [ ] 办公室阶段⑦：桌宠接管主入口后悬浮条退场
- [ ] P1：面试监听与 TTS 说话、静态气泡、alpha 命中测试、全屏隐藏、安静模式、收起为桌宠
- [ ] P2：自定义皮肤包、Live2D/VRM 适配器、任务中心与多会话聚合；办公室场景（按模式分办公区、工位绑定 bot、点击工位进详情）见 [桌宠领域分层与办公室场景](../../notes/proposed/architecture/2026-12-14-pet-domain-boundaries-and-office.md)

P0 实现取舍与测试证据见 `docs/notes/implemented/feature/2026-12-14-desktop-pet-p0.md`；Windows 11 的非激活点击、拖动与多屏恢复仍待实机验证。

## 下一步

阶段⑥双窗口解耦已落地且 Windows 11 实机复验通过（悬浮 / 入口点击 / 气泡 / Esc / 办公室 / 零闪动 / 面试入口）；2026-12-16 按用户反馈改为点击桌宠展开功能入口、对话由右下角图标直达当前会话，并暂时屏蔽办公区入口（`PetOffice` 与 `layout` 契约保留、UI 不可达）。随后继续落地 [桌宠领域分层与办公室场景](../../notes/proposed/architecture/2026-12-14-pet-domain-boundaries-and-office.md) 的阶段④多会话原生菜单（待产品确认）、正式办公室（需重新评审形态后再恢复入口，并补布局资产、性能采样器与降级链）、阶段⑦悬浮条退场，以及 Windows 11 实机复验点击/拖动/误触/穿透/多显示器/共享屏幕与打包托盘，并补浮层顶部贴边的纵向夹取/补偿。

## 验收

开启桌宠后，聊天、截图答题与面试的状态变化无需打开面板即可观察；透明区域点击穿透、不抢前台焦点；隐身共享屏幕与自有截图都不包含桌宠；位置可恢复；托盘可显示/隐藏、打开对话、设置和退出。

## 风险 / 阻塞

非激活窗口点击可靠性、捕获保护不可用、自有截图排除、状态抖动与动画性能、形象素材授权均需实机验证或提前定约束。
