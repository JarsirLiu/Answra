# Note：桌宠领域分层与办公室场景

状态：提案

## 问题

P0 的桌宠只回答“助手在做什么”，状态派生却依赖一条自下而上的回调链：`useConversationChat` 持有 `queued` / `sendPending`，经 `ChatFeaturePanel` 的 `onActivity` 回调到 `FloatingBarApp` 的 `chatActivity` state，再和截图答题、面试语音拼成一次派生。这条链有三个后果：

1. 每新增一个事实就要手工穿过三层 props。P0 之后修“回复结束仍显示排队中”时，`queued` 就是这样逐层加的，漏一层就回归。
2. `packages/ui/src/pet/petView.ts` 反过来 import `components/chat/conversationMessage` 的类型：桌宠域认识聊天面板的内部形态，依赖方向反了。
3. 单 actor 假设写死在契约里（`PetView { state, revision }`、`actorId → conversationId` 一对一），无法表达“多个 bot 同时在跑”“同一个 bot 有多个会话”。

同时，下一阶段产品方向从“一个桌宠”扩到“办公室”：按模式分办公区，每个 bot 一个工位，点击工位进入对应会话详情；桌宠自己还要能吐文本。如果继续用现在的单 actor 契约与回调链，这三件事都会变成在错误的地基上加盖。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/channels/pet.ts`、`channels.ts`、`bridge.ts`
  - `packages/ui/src/pet/`：`petView`、`usePetPublisher`、`usePetPresentation`、`PetWindowApp`、`PetStage`、`PetWindow.css`
  - 新增 `packages/ui/src/session/activityFacts.ts`（中立事实层）
  - `packages/ui/src/app/`：`FloatingBarApp.tsx`、`ChatFeaturePanel.tsx`、`useConversationChat.ts`
  - `apps/desktop/src/main/pet/`：`petService`、`petWindowController`、`petStateStore`、`petIpc`
  - `apps/desktop/src/main/windowSurfaceRegistry.ts`（`topmostKeeper` 参与策略）
  - `apps/desktop/src/main/capture/captureIpc.ts`（office 布局下的隐藏/恢复）
  - `scripts/pet-assets/`（工位布局与办公室背景资产）
- UI/进程/协议/持久化表面：
  - `answra:pet:*` 契约由单 actor 改为 actor 集合：新增 `Release`、`Scene`、`Actor`、`Speech`、`Focus`，`Action` 白名单改成带 `actorId` 的意图
  - `pet/state.json` 增加 `layout` 与 `anchor`（窗口定位从“窗口左上角”改为“角色锚点”）
  - `role: "pet"` 窗口由固定 `128 × 156` 增加 `office` 布局尺寸
- 相关 Note：
  - [桌面形象与工作状态桌宠 P0](../../implemented/feature/2026-12-14-desktop-pet-p0.md)
  - [桌面形象与工作状态桌宠（提案）](../../proposed/feature/2026-12-14-desktop-pet-state-avatar.md)
  - [原生窗口生命周期与共享策略注册](../../implemented/architecture/2026-10-14-window-surface-lifecycle.md)
  - [声明式浮窗系统 P0](../../implemented/architecture/2026-11-11-declarative-surface-p0.md)
  - [多 Bot 会话注册与交接分层](./2026-12-14-multi-bot-handoff-layering-and-hardening.md)

## 提案

### 1. 活动事实所有权反转：谁拥有事实谁发布

新增中立事实层 `packages/ui/src/session/activityFacts.ts`，只放一个 UI 投影类型和一张按 actor 键的可订阅快照：

```ts
export interface ConversationActivity {
  listening?: boolean;
  speaking?: boolean;
  pending: boolean;
  thinking: boolean;
  working: boolean;
  replying: boolean;
  waiting: boolean;
  error?: string;
}

export function publishActivity(actorId: string, activity: ConversationActivity | undefined): void;
export function getActivitySnapshot(): Readonly<Record<string, ConversationActivity>>;
export function subscribeActivity(listener: () => void): () => void;
```

- `useConversationChat` 在自己的 effect 里发布——它本来就持有 `activeTurnId` / `sendPending` / `queued` / `replyError`，事实不再出门。
- `activityFromConversation` 从 `pet/petView.ts` 搬到聊天域：它认识 `ConversationViewMessage`，只有聊天域该认识。
- `derivePetState` 收敛成 `(connection, activity) => PetState`；`listening` / `speaking` 变成 `ConversationActivity` 的字段，每个 actor 只有一种事实形状。
- `pickConversationActivity` 被 `aggregateActorState(reports)` 取代：同一 bot 多个会话时按 `derivePetState` 的同一优先级取最高，并返回参与聚合的数量用于角标。
- 删除 `ChatFeaturePanel` 的 `onActivity` prop 与 `FloatingBarApp` 的 `chatActivity` state。

`waiting` 只认 `queued === true`，不由 `sendPending` 推导；这条已在 P0 缺陷修复中确立，本提案把它连同 `queued` 一起收进 `ConversationActivity`，避免再次跨层转发。

### 2. actor 模型：工位绑定 bot，会话是占用者

三个 id 分开，不再混用：

| 层 | 取值 | 数量 | 作用 |
|---|---|---|---|
| `mode` | `chat` / `answer` / `interview` | 2~3，编译期确定 | 办公区 |
| `actorId` | 等于 `botId`（如 `conversation.general`） | 有限，来自启动期不可变的 bot 目录 | 工位 |
| `conversationId` | `active-chat-conversation`、`iv-rehearsal-*` | 无界 | 占用者 |

契约（`packages/shared/src/channels/pet.ts`）：

```ts
export interface PetActorReport {
  actorId: string;
  mode: PetMode;
  label: string;
  conversationId: string;
  state: PetState;
  summary?: string;
}

export interface PetActorView {
  actorId: string;
  mode: PetMode;
  label: string;
  state: PetState;
  summary?: string;
  conversationCount: number;
  revision: number;
}

export interface PetScene {
  layout: "single" | "office";
  primaryActorId: string;
  actors: readonly PetActorView[];
}
```

- 主窗口 renderer 只上报 `PetActorReport`，main 维护 `actorId → { view, conversations: Set<conversationId> }`，按 actor 盖 `revision`、算 `conversationCount`，再推 `Actor` 增量。
- `PET_WINDOW_SIZE` 之外新增 `PET_OFFICE_SIZE`；尺寸由 `layout` 派生，不写死在组件里。
- 只有运行中的会话进入 `conversations`；会话结束由 `PetChannels.Release` 显式移除，不靠状态回落猜测。
- `summary` 由拥有事实的领域自己产生（聊天域认识 tool part，面试域认识 stage）。桌宠不解析工具输出，与 TUI 的 `transcript/tool` 同一原则。
- `primaryActorId` 在 renderer 侧选定：当前模式的活动 actor → 最近活跃 actor → 稳定默认工位。任何情况下都必须有一个主 actor，否则桌宠会在没有会话时整只消失。

### 3. single 与 office 是同一窗口的两种布局，互斥不并存

| 布局 | 尺寸 | 内容 | 何时 |
|---|---|---|---|
| `single` | `128 × 156` | 只有主 actor | 默认 |
| `office` | 由布局表派生（初始 `520 × 360`） | 全部办公区与工位 | 托盘/设置/动作展开，失焦或空闲自动收起 |

- 两者是同一个 `pet` 窗口的 `layout` 切换，不是两个窗口；切换时 `setBounds` 一次。
- 办公室里的“自己”就是 `single` 形态那只，不引入第二套形象。
- 空闲工位不是空的：跑 `idle` 帧打盹，亮灯的工位跑 `working` / `error`。这是办公室观感的来源，不需要新增状态。
- 工位布局来自资产（`scripts/pet-assets/office.json`：背景图 + 工位槽位），不在组件里写死坐标。
- 持久化改为**锚点**模型：`state.json` 存角色右下角的屏幕点，窗口 bounds 由 `anchor + layout` 派生。`single` 向右上扩展气泡、`office` 向左下铺开，角色在屏幕上的位置都不变。旧 `position` 一次性迁移（`anchorVersion: 2`），迁移函数留在 `petStateStore` 并单测。

### 4. 点击链路：pet 窗口只发 actorId，映射留在受信一侧

```
pet renderer  → { type: "focus", actorId, conversationId? }
main          → 注册表解析 actorId → { mode, conversationId }
              → 主 renderer { type: "open-panel", panel: mode, conversationId }
主 renderer   → surfaces.openPanel(mode) + sessions.select(conversationId)
```

- `PetAction` 白名单：`focus` / `menu` / `capture` / `settings` / `layout`。所有带 actor 的动作必须同时校验 `actorId` 是注册表里的键。
- 点击分支：1 个会话直接进详情；≥2 个弹原生菜单列会话（标题 + 相对时间）；0 个打开该 bot 最近一个会话或忽略。
- 详情永远在面板里。`pet` 窗口 `focusable: false` + `nonActivating: "always"` 的保护链不能破，所以办公室只能点、不能输入。

### 5. 气泡：独立 Speech 通道，场景内区域，不逐 token

- 新增 `PetChannels.Speech`，载荷 `{ actorId, text, tone: "reply" | "error" | "status", final, revision }`，与状态通道分开；状态每秒都可能跳，文本一轮一条，混用一个 `revision` 会让每次状态变化都重发正文。
- renderer 侧 200ms 节流 + 收口立即发一次；气泡是预览，不是正文。
- `packages/ui/src/pet/speech.ts` 导出纯函数 `toBubbleText(text, max = 140)`：去代码块、去链接、折叠空白、超长截断，直接单测。
- 气泡是场景窗口内的区域，不新开窗口。`single` 只在气泡出现/消失时 resize 一次（向左上扩展），不随文本长度抖动；`office` 预留固定气泡区，完全不 resize。同一条消息内的文本更新只改 `textContent`。
- 气泡不解析 Markdown，也不朗读；朗读属于 P1 的 TTS，用 `speaking` 事实接。

### 6. 性能预算与降级

已实测的素材事实：帧图 `256 × 256` RGBA，解码后 `256 KB/帧`，磁盘 `~50 KB/帧`。按“每工位只给 `idle` / `working` / `error` 三套、各 2 帧”计算：

| 项 | single（今天） | office（5 工位） |
|---|---|---|
| 帧文件 | 19 帧 ≈ 1 MB | 30 帧 ≈ 1.5 MB |
| 解码内存 | ≈ 5 MB | ≈ 7.5 MB |
| 同时挂载 `<img>` | ≤3 | 15 |
| 定时器 tick | 空闲 ~0.6/s，工作 ~4.5/s | 最坏 23/s |
| IPC 上行 | ≤3/s（350ms 停留门控） | 增量 ≤15/s，每条 <1 KB |

帧数不是瓶颈，三处必须改：

1. **office 态退出秒级 `nudgeTopmost`。** 现状每 `1000ms`（`TOPMOST_KEEPER_INTERVAL_MS`）对每个可见 topmost 窗口 `moveTop()`；窗口面积从 2 万像素涨到 19 万像素后，每次 z-order 变更都要重新合成更大的分层窗口。office 改为在 `show` / 可见性 / 焦点变化时 nudge，置顶本身仍由 `setAlwaysOnTop` 保证。
2. **命中判定不再用 `elementFromPoint`。** 改为 `ResizeObserver` 缓存角色/气泡矩形，指针进入时做纯数值比较，`pointermove` 用 rAF 合并，只在穿透状态真正翻转时发 IPC。今天小窗很少被扫过，办公室铺在桌面上就是 60~120 次/秒的布局命中测试。
3. **状态推送走 actor 增量**，不广播整场景；`PetWindowApp` 按 `actorId` 更新 Map，`React.memo` 让只有变化的工位重渲染。

红线（写进实现与评审）：

- 每工位只给 3 套帧、各 2 帧；完整 10 套只留给主 actor。
- 办公室背景用一张静态 PNG，禁止 `backdrop-filter` / `blur`：大面积实时模糊在 Windows 分层透明窗口上比所有帧加起来都贵。
- 同时播动画的工位设上限（建议 4），超出降为静态帧 + 状态点。
- office 不挂任何 transcript 或工具输出。
- 窗口不可见时停帧定时器（Chromium 的后台节流只是兜底，不是设计）。

降级链由采样器驱动，不需要用户设置：

```
丢帧 > 5% 持续 2 个采样窗
  → 停 idle 眨眼、working 帧间时长 ×2
  → 仍有问题：只保留主 actor，其他工位静态化
  → 仍有问题：office 退回 single
```

采样器只在 `ANSWRA_PET_PERF=1` 或开发态启用：renderer 侧 `requestAnimationFrame` 采样 5s 算丢帧率，main 侧 `app.getAppMetrics()` 每 10s 打一行（renderer/GPU 的 CPU 与内存）。打包态不跑。

### 7. 分阶段

| 阶段 | 内容 | 触及 |
|---|---|---|
| ① | 活动事实收敛：`session/activityFacts.ts`、各领域自己发布、删两层 prop 转发、`activityFromConversation` 迁到聊天域 | 纯 renderer，用户不可见 |
| ② | 契约与注册表：`PetActorReport` / `PetActorView` / `PetScene`、`Release` / `Scene` / `Actor` / `Focus`、per-actor revision、`aggregateActorState` | shared + main + ui |
| ③ | 气泡：`Speech` 通道、`toBubbleText`、节流、锚点与按需 resize | ui + main |
| ④ | 入口：单击开模式菜单、点击工位 `focus`、多会话原生菜单 | ui + main |
| ⑤ | 办公室：布局资产、工位渲染、`layout` 切换、性能采样器与降级 | 资产 + ui + main |
| ⑥ | 多并行聊天会话（会话注册表） | 会话层，独立 Note 评估 |

① 必须先做，因为 ② 的注册表就是 ① 那张 Map 的扩展。③ ④ 可并行。⑤ 依赖 ②③④。⑥ 不阻塞任何一步，也不在本提案范围内。

阶段①已于 2026-12-14 落地：新增 `packages/ui/src/session/activityFacts.ts`（按 actor 键发布/订阅、快照引用稳定），聊天与答题共用 `packages/ui/src/app/chatActivity.ts` 的投影并在 `useConversationChat` 内发布，面试在 `useInterviewFeature` 内发布语音事实；`derivePetState` 收敛成 `(connection, activity)`，`aggregateActivity` 取代面板回调链，`ChatFeaturePanel.onActivity` 与 `FloatingBarApp.chatActivity` 已删除；`packages/ui/test/petBoundaries.test.ts` 强制 `pet/**` 不得反向依赖 `app/**`、`components/**`。其余阶段仍为提案。

## 模块边界

依赖方向固定为：

```
packages/shared/src/channels/pet.ts            契约（无 UI、无 React）
        ↑
packages/ui/src/session/activityFacts.ts       中立事实层（不 import pet、不 import 面板）
        ↑                       ↑
聊天 / 答题 / 面试领域（只发布）    packages/ui/src/pet（只订阅 + 纯派生 + 播放）
        \                      /
         packages/ui/src/app  唯一组合根：选主 actor、拼 connection、传给 publisher
```

| 从 → 到 | 允许 | 说明 |
|---|---|---|
| `pet/*` → `session/activityFacts`、`@answra/shared` | ✅ | 只读事实与纯派生 |
| `pet/*` → `app/*`、`components/*` | ❌ | 今天 `petView.ts` 导入 `conversationMessage` 就是违规项，本次必须清掉 |
| chat / interview 面板 → `session/activityFacts` | ✅ | 只发布自己的事实，不认识桌宠 |
| chat / interview 面板 → `pet/*` | ❌ | 包括类型导入 |
| `app/*` → 上述全部 | ✅ | 唯一组合根 |
| main `pet/*` → `capture/*`、`window.ts` | 仅经现有 facade | 不复制隐藏/恢复与置顶策略 |

强制手段：`packages/ui/src/pet/**` 加 biome `overrides` + `noRestrictedImports` 禁止 `../app/*` 与 `../components/*`；若当前 biome 版本不支持按路径覆盖，则加一条扫 import 的 vitest。规则不落成检查就等于没有。

桌面 main 侧的边界沿用 P0：`petService` 是主进程唯一入口，`petWindowController` 只持有窗口生命周期，`petIpc` 只做 sender 与载荷校验；main 不推导状态，pet 窗口不订阅 transcript、不发 Agent 命令。

## 曾考虑的替代方案

- **保留面板回调链，只在 `FloatingBarApp` 里多接几个源：** 改动最小，但事实仍由子组件向上 `setState`，每加一个入口就多一层转发；`queued` 已经证明这条路会漏。舍弃。
- **让 pet 窗口直接订阅 `SessionFrame` 自己折叠：** 会引入第二套 transcript 折叠与恢复语义，且 pet 不知道当前模式与活动会话。舍弃，办公室只吃 `ActorSnapshot`。
- **工位绑定会话，而不是 bot：** 每个会话一只桌宠，位置稳定性和空间记忆都保不住，同一个 bot 的两个会话长得一模一样、无法区分；会话数无界还会让办公室持续变长。改为工位绑定 bot，会话聚合成角标 + 菜单。
- **办公室常驻大窗：** 省掉展开/收起逻辑，但常驻一块 `520 × 360` 的透明置顶窗会持续参与合成与 z-order 维护，隐私面也变大。改为 `single` / `office` 互斥切换。
- **给气泡再开一个 `pet-bubble` 窗口：** 能避免场景窗口 resize，但多一整套窗口生命周期、位置跟随与截图隐藏逻辑，收益只在文本很长时出现。改为场景窗口内预留区域 + 出现/消失时一次 resize。
- **气泡逐 token 流式推送：** 观感最好，但 60 fps 级别的 IPC + 文本重排，且气泡本来就是预览。改为 200ms 节流 + `final` 收口。
- **每个 bot 都补全 10 套状态帧：** 资产量随 bot 数线性膨胀（当前 1 个角色 19 帧 ≈ 1MB），而且“在做什么”由 `summary` 文本承担，帧表达不了细节。改为每工位 3 套、各 2 帧。
- **把聊天输入搬进桌宠窗口，彻底去掉悬浮条：** 会破坏 `focusable: false` + `nonActivating` + `stealth-only` + `failClosed` 这一整串保护的设计前提（它们是围绕“永不抢焦点”建立的）。悬浮条可以退化，但可聚焦的承载窗口必须存在。
- **靠“已经优化过了”承诺流畅：** 没有指标就无法回归。改为预算表 + 采样器 + 自动降级链，最坏情况退回今天的小桌宠。

## 验收标准

- 可观察结果：
  - 关闭桌宠时行为与 P0 完全一致；`single` 布局尺寸、位置、交互不变。
  - 聊天回复结束后桌宠不再停留在“排队中”；只有宿主以 `queued` 确认时才显示。
  - 打开办公室，聊天 / 答题 / 面试各占一个区，工位按 bot 排列；空闲工位打盹，活动工位播放对应动作并显示摘要。
  - 点击只有 1 个会话的工位，直接进入该会话详情；有多个会话时先出原生菜单。
  - 回复时主 actor 上方出现文本气泡，超长截断，代码块被折叠成文字。
  - 展开办公室后 `single` 形态的桌宠不重复出现。
- 自动化验证：
  - `packages/ui/test/activityFacts.test.ts`：按 actor 发布/取消、快照不可变、订阅通知。
  - `packages/ui/test/petView.test.ts`：`derivePetState(connection, activity)` 优先级、`aggregateActorState` 多会话聚合与计数。
  - `packages/ui/test/petSpeech.test.ts`：`toBubbleText` 的代码块/链接/超长/空白处理。
  - `packages/ui/test/PetWindowApp.test.tsx`：per-actor revision 丢弃、布局切换、多点命中、`focus` 动作只带 `actorId`。
  - `packages/ui/test/FloatingBarApp.pet.test.tsx`：不再经 `onActivity` 回调仍能发布；主 actor 选择规则。
  - `apps/desktop/test/petIpc.test.ts`：新增频道的 sender 校验、`actorId` 白名单、`Release` 幂等。
  - `apps/desktop/test/petStateStore.test.ts`：`anchorVersion` 迁移与 `layout` 持久化。
  - `apps/desktop/test/petWindowController.test.ts`：布局切换 `setBounds`、office 态不参与秒级 nudge。
  - 边界检查：`pet/**` 不得导入 `app/**` 与 `components/**`。
  - 门禁：`pnpm verify`、`pnpm notes:check`、`pnpm roadmap:check`。
- 需要的实机验证（Windows 11）：
  - 办公室展开 60s，`requestAnimationFrame` 丢帧率 < 1%，主进程 CPU < 3%。
  - 鼠标在办公室窗口上持续移动时，主进程 CPU 不高于静止时 +1%，且不出现穿透闪烁。
  - 开关办公室 20 次，renderer/GPU 进程内存无单调增长。
  - 隐身开启/关闭两种状态下，办公室均不出现在自有截图与共享屏幕中。
  - 多显示器与不同 DPI 下，`single` ↔ `office` 切换后角色屏幕位置不漂移。

## 风险

- **契约是破坏性变更。** `PetView` / `PetChannels.State` / `PET_ACTIONS` 会被替换，desktop 与 ui 必须同一次提交改完；仓库内没有外部消费者，但正在跑的开发脚本可能读旧频道。
- **`anchor` 迁移可能让老用户桌宠跳位。** 旧文件存的是窗口左上角，换算成角色锚点只能近似；迁移失败必须回落到默认位，不能抛错导致开关读不出来。
- **answer profile 没有聊天域。** 办公区集合必须由可用 feature 派生（`__ANSWRA_FEATURE_*`），不能写死三个区，否则独占安装包会渲染空区。
- **办公室资产成本。** 背景图 + 每 bot 3 套帧仍随 bot 数增长；`office.json` 与出图脚本要能只重出变化的部分。
- **透明大窗在部分显卡驱动上的合成开销未知。** 只能在实机测；降级链是兜底，不是替代测量。
- **多并行聊天会话不在本提案内。** 办公室初期最多 3 个工位（聊天 / 答题 / 面试各一）；“同时看 N 条并行聊天”需要会话注册表，必须单独评估。
- **`primaryActorId` 规则是产品判断。** 当前模式优先可能让用户觉得“我明明想看面试，桌宠却在聊天”，需要实机观察后再调，先把规则写成纯函数便于替换。
