---
id: RM-0007
title: "桌面形象与工作状态桌宠"
status: in-progress
parent: null
depends: []
milestone:
ref: docs/notes/proposed/feature/2026-12-14-desktop-pet-state-avatar.md
updated: 2026-12-14
shipped: []
external: null
---

## 目标

在不打开面板的情况下，用桌面上的常驻形象表达助手的空闲、监听、思考、执行工具、回复、完成、出错和离线状态，并提供打开对话、截图提问等轻入口。

## 进展

- [x] P0：pet 窗口、状态派生与发布、一套内置形象（生成位图帧、每状态 2~3 帧的眨眼/打字/写字/口型循环）、单击打开/右键菜单/拖动、位置记忆、设置开关、捕获保护、截图排除与托盘；设置页只保留开关，双击不再触发截图（2026-12-14 调整）
- [x] 办公室阶段①：活动事实收敛到 `packages/ui/src/session/activityFacts.ts`，聊天/答题/面试各自发布，桌宠只订阅并聚合主 actor；删除面板 `onActivity` 回调链
- [x] 办公室阶段②：`PetActorReport` / `PetScene` / `Actor` 契约替换单 actor 契约；主进程 `actorRegistry` 按 `actorId` 盖 revision 并聚合 `1 actor : N conversations`；renderer 新增占用声明、report join、场景 reducer；`petService` 退回接线
- [x] 办公室阶段③：`Speak` / `Speech` 频道、`PetSpeechDraft` / `PetSpeech` 契约；`toBubbleText` 投影与 per-actor 200ms 节流；main 盖章 revision，`single` 扩窗显示气泡并在 9s 后收起且角色位置不漂移
- [ ] P1：面试监听与 TTS 说话、静态气泡、alpha 命中测试、全屏隐藏、安静模式、收起为桌宠
- [ ] P2：自定义皮肤包、Live2D/VRM 适配器、任务中心与多会话聚合；办公室场景（按模式分办公区、工位绑定 bot、点击工位进详情）见 [桌宠领域分层与办公室场景](../../notes/proposed/architecture/2026-12-14-pet-domain-boundaries-and-office.md)

P0 实现取舍与测试证据见 `docs/notes/implemented/feature/2026-12-14-desktop-pet-p0.md`；Windows 11 的非激活点击、拖动与多屏恢复仍待实机验证。

## 下一步

落地 [桌宠领域分层与办公室场景](../../notes/proposed/architecture/2026-12-14-pet-domain-boundaries-and-office.md) 阶段④入口（单击工位 `focus`、多会话原生菜单）与阶段⑤办公室视觉（布局资产、`layout` 切换、性能采样器与降级链）；办公室依赖前四阶段。同时按 P0 实施 Note 的待验证清单在 Windows 11 上跑非激活点击/穿透/拖动、多显示器、共享屏幕与打包托盘。

## 验收

开启桌宠后，聊天、截图答题与面试的状态变化无需打开面板即可观察；透明区域点击穿透、不抢前台焦点；隐身共享屏幕与自有截图都不包含桌宠；位置可恢复；托盘可显示/隐藏、打开对话、设置和退出。

## 风险 / 阻塞

非激活窗口点击可靠性、捕获保护不可用、自有截图排除、状态抖动与动画性能、形象素材授权均需实机验证或提前定约束。
