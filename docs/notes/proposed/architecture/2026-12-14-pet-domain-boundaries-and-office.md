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
  - 新增 `packages/shared/src/pet/statePriority.ts`（状态优先级唯一实现，经 `@answra/shared/pet` 导出）
  - `packages/ui/src/pet/`：`petView`、`usePetPublisher`、`usePetPresentation`、`PetWindowApp`、`PetStage`、`PetWindow.css`
  - 新增 `packages/ui/src/session/activityFacts.ts`（活动事实层）、`packages/ui/src/session/actorCatalog.ts`（占用声明层）
  - 新增 `packages/ui/src/pet/actorState.ts`、`actorReports.ts`、`sceneReducer.ts`、`usePetScene.ts`
  - `packages/ui/src/app/`：`FloatingBarApp.tsx`、`ChatFeaturePanel.tsx`、`useConversationChat.ts`、`useInterviewFeature.ts`
  - 新增 `packages/ui/src/app/useActorReports.ts`、`useBotDirectory.ts`、`usePetFocus.ts`
  - `apps/desktop/src/main/pet/`：`petService`、`petWindowController`、`petStateStore`、`petIpc`
  - 新增 `apps/desktop/src/main/pet/actorRegistry.ts`、`petActionRouter.ts`
  - 新增 `packages/shared/src/pet/scene.ts`（场景装配与增量应用的纯函数，main 与 pet 渲染器共用）
  - `apps/desktop/src/main/window.ts`（facade 转发）、`apps/desktop/src/preload/index.ts`
  - `apps/desktop/src/main/windowSurfaceRegistry.ts`（`topmostKeeper` 参与策略）
  - `apps/desktop/src/main/capture/captureIpc.ts`（office 布局下的隐藏/恢复）
  - `scripts/pet-assets/`（工位布局与办公室背景资产）
- UI/进程/协议/持久化表面：
  - `answra:pet:*` 契约由单 actor 改为 actor 集合：`State` 换成 `Scene` + `Actor`，`Publish` 换成 `Report`，新增 `Release`、`SceneIntent`；`Speech` 属阶段③；`focus` 作为 `Action` 的一个 type，**不再单开 `Focus` 频道**（理由见第 4 节）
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
- `pickConversationActivity` 的“从多个活动里挑一个”不再留在 renderer：同一 bot 多个会话的聚合发生在主进程 `actorRegistry`，用 shared 的 `dominantPetState` 按同一优先级取最高，`conversationCount` 由注册表的 `Set<conversationId>` 直接给出；renderer 只负责把每个会话报上去。
- 删除 `ChatFeaturePanel` 的 `onActivity` prop 与 `FloatingBarApp` 的 `chatActivity` state。

`waiting` 只认 `queued === true`，不由 `sendPending` 推导；这条已在 P0 缺陷修复中确立，本提案把它连同 `queued` 一起收进 `ConversationActivity`，避免再次跨层转发。

### 2. actor 模型：工位绑定 bot，会话是占用者

三个 id 分开，不再混用：

| 层 | 取值 | 数量 | 作用 |
|---|---|---|---|
| `mode` | `conversation` / `exam` / `interview` | 2~3，编译期由 profile 决定 | 办公区 |
| `actorId` | 等于 `botId`（如 `conversation.general`） | 有限，来自启动期不可变的 bot 目录 | 工位 |
| `conversationId` | `active-chat-conversation`、`iv-rehearsal-*` | 无界 | 占用者 |

`mode` 直接复用 `packages/ui/src/model.ts` 的 `Mode` 词汇，不在 shared 里另造 `chat` / `answer`。理由：办公区分组键必须和面板、`MODES` 文案是同一套词；再造一套，renderer 里就要多一张 `PetMode → Mode → SurfacePanel` 的映射表，这张表迟早会和 `MODES` 漂移。`SurfacePanel`（`chat` / `interview` / `notes` / `settings`）里没有 “exam”，说明**面板词表本来就不适合当分组键**，主进程更不该认识它。

契约（`packages/shared/src/channels/pet.ts`）：

```ts
export const PET_MODES = ["conversation", "exam", "interview"] as const;
export type PetMode = (typeof PET_MODES)[number];

/** renderer → main：一个工位的占用与状态，每个存在的 actor 一条。 */
export interface PetActorReport {
  actorId: string;
  mode: PetMode;
  label: string;
  /** 只有存在活动会话时才有；缺省表示工位空闲但存在。 */
  conversationId?: string;
  state: PetState;
  summary?: string;
}

/** main 盖好 revision 后保存的工位视图。 */
export interface PetActorView {
  actorId: string;
  mode: PetMode;
  label: string;
  state: PetState;
  summary?: string;
  conversationCount: number;
  revision: number;
}

export type PetLayout = "single" | "office";

/** main → pet 窗口的完整场景快照。 */
export interface PetScene {
  layout: PetLayout;
  primaryActorId: string;
  actors: readonly PetActorView[];
}

/** main → pet 窗口的单工位增量；`view: null` 表示该工位已移除。 */
export interface PetActorDelta {
  actorId: string;
  view: PetActorView | null;
}

/** renderer → main：解除占用；不带 conversationId 表示整个工位下线。 */
export interface PetReleaseRequest {
  actorId: string;
  conversationId?: string;
}

/** renderer → main：谁是主 actor。选择规则是产品判断，只在 renderer 侧实现。 */
export interface PetSceneIntent {
  primaryActorId: string;
}
```

频道与方向（`PetChannelMap` 同一笔改完）：

| 频道 | 方向 | 载荷 |
|---|---|---|
| `Report` | 主 renderer → main | `PetActorReport` |
| `Release` | 主 renderer → main | `PetReleaseRequest` |
| `SceneIntent` | 主 renderer → main | `PetSceneIntent` |
| `Scene` | main → pet | `PetScene`（全量，就绪/布局切换时） |
| `Actor` | main → pet | `PetActorDelta`（增量） |
| `Ready` / `Action` / `ActionForwarded` / 设置四件套 / `SetPassthrough` | 不变 | 见 P0 契约 |
| `Speech` | main → pet | 阶段③气泡文本；`single` 只走浮层，`office` 仍由宠物窗口画 |
| `OverlayReady` | pet-overlay → main | 浮层就绪后请求当前 `PetOverlayView` |
| `OverlayView` | main → pet-overlay | `PetOverlayView`（气泡/入口/贴边偏移 `contentShiftX`） |
| `OverlayAction` | pet-overlay → main | 白名单 `PetAction`，与宠物窗口动作同一路由 |
| `OverlayDismiss` | pet-overlay / pet → main | 浮层主动收起（Esc），展开状态仍由 main 唯一所有 |

四条所有权规则，写进实现与评审：

1. **状态增量由 main 盖章。** renderer 只发 `PetActorReport`（不带 revision）；`actorRegistry` 按 `actorId` 自增 revision、按 `Set<conversationId>` 算 `conversationCount`、用 `dominantPetState` 聚合同一工位的多个会话。renderer 不参与排序。
2. **`layout` 归 main，`primaryActorId` 归 renderer。** 布局是窗口事实（托盘/设置/持久化），只能有一个写者；主 actor 是产品判断（当前模式优先），main 不知道当前模式。两者在 main 的 `buildPetScene` 合流，`SceneIntent` 只传一个字段。
3. **`label` 来自 bot 目录，不在桌宠域抄一份。** 主 renderer 通过已有的 `listBots()` 端口缓存 `botId → name`（`useBotDirectory`）；接口不可用或该 actor 不在目录里时回落到 `mode` 文案。`activityFacts` 与 `pet/**` 都不再持有 bot 名录。
4. **工位存在与占用是两件事。** `conversationId` 缺省表示“工位在、但没开会话”（`conversationCount = 0`，点击走“0 个会话”分支）；`Release` 带 `conversationId` 只解除占用，不带才下线工位。会话结束不会让工位消失，桌宠也不会因为关面板而整只消失。
5. **桌宠永远有一个主 actor。** renderer 在没有任何活动会话时，仍为当前模式的默认 actor 发一条 `idle`（连接断开则为 `offline`）report；`actorCatalog` 持有 `mode → 默认 actorId`，这是覆盖“关掉面板后桌宠还在”的唯一来源，主进程不再补默认值。

阶段②的注册表支持 `1 actor : N conversations`，但今天事实层每个 actor 仍只有一个活动会话（聊天单活动会话、面试演练/资料整理是两个 actor）。`Set` 与角标计数是为后续多并行聊天会话预留，不提前实现并行聊天。

#### 2.1 模块拆分：按职责分层，不按进程平铺

提案的“触及：shared + main + ui”只是影响面，不是文件组织。若照着字面把注册表、revision、场景拼装、动作白名单、菜单、持久化全写进 `petService.ts`，它会在一个阶段内变成新的上帝对象；若把 `actorId → mode → label` 写进 `FloatingBarApp`，组合根就会硬编码产品名录。因此阶段②按下面四层落文件：

| 层 | 文件 | 只做 | 明确不做 |
|---|---|---|---|
| 契约 | `shared/src/channels/pet.ts` | 类型、类型守卫、频道映射、尺寸常量 | 不 import React/Electron；不放优先级函数 |
| 纯规则 | `shared/src/pet/statePriority.ts`（新，`@answra/shared/pet` 导出） | `PET_STATE_PRIORITY` + `dominantPetState(states)` | 不认识 activity、transcript、actor |
| 纯规则 | `ui/src/pet/actorState.ts`（新） | `selectPrimaryActor`、`sortActors` | 不 import app/components/session 存储 |
| 纯规则 | `ui/src/pet/actorReports.ts`（新） | 活动事实 + 占用声明 + 目录 + 连接 + 当前模式 → `PetActorReport[]`（含默认工位兜底） | 不发布、不订阅 |
| 纯规则 | `ui/src/pet/sceneReducer.ts`（新） | 场景/增量应用 + `(actorId, revision)` 单调过滤 | 不订阅 IPC、不渲染 |
| 纯规则 | `ui/src/pet/speech.ts`（新，阶段③） | `toBubbleMarkdown` 单行 Markdown 投影 | 不订阅、不发 IPC |
| 纯规则 | `ui/src/pet/speechThrottle.ts`（新，阶段③） | per-actor 200ms 合并 + `final` 立即发 | 不认识 actor 语义、不读桥 |
| 事实 | `ui/src/session/speechFacts.ts`（新，阶段③） | 领域原始文本 → 订阅者 | 不快照、不 import `pet/**` |
| 组合 | `ui/src/app/usePetSpeechPublisher.ts`（新，阶段③） | 订阅 → 投影 → 节流 → bridge | 不渲染 |
| 组合 | `ui/src/app/useConversationSpeech.ts`（新，阶段③） | 会话视图 → 气泡事实；只收口本轮流式过的消息，只取最后一个 text part | 不投影文本、不发 IPC |
| 事实 | `ui/src/session/activityFacts.ts` | “这个 actor 正在做什么” | 不持有 bot 名、mode、会话 id |
| 事实 | `ui/src/session/actorCatalog.ts`（新） | “这个 actor 开着哪个会话”（`{ mode, conversationId }`） | 不 import `pet/**`、`app/**`；不推导状态 |
| 组合 | `ui/src/app/useActorReports.ts`（新） | 订阅两套事实 + 调纯函数 join、选主 actor | 不写 UI、不发 IPC |
| 组合 | `ui/src/app/useBotDirectory.ts`（新） | `listBots()` 缓存成 `botId → name` | 不写死 bot 名录 |
| 组合 | `ui/src/app/usePetFocus.ts`（新） | 收 `focus` → `actorId → mode → panel`；入口动作走 `openChat`/`openInterview`（与导航条共用模式切换） | 不复制连接/会话状态；不只开面板而漏切模式 |
| 副作用 | `ui/src/pet/usePetPublisher.ts` | report 差分 → `Report` / `Release` | 不聚合、不选主 |
| 副作用 | `ui/src/pet/usePetScene.ts`（新） | 桥订阅 → `sceneReducer` | 不渲染 |
| 视图 | `ui/src/pet/PetWindowApp.tsx` | 只画角色按钮、状态 chip、右下角对话 badge 与动作；单击角色发 `entries`、badge 发 `chat`，4px 阈值区分拖动并上报 `Drag`；`office` 预览分支保留但当前无 UI 入口 | 不画气泡/入口浮层、不维护展开状态、不碰窗口尺寸 |
| 视图 | `ui/src/pet/PetOverlayApp.tsx` + `PetOverlay.css`（新，阶段⑥双窗口） | 独立浮层只投影 main 给的 `PetOverlayView`：气泡 + 单层浅弧五功能入口；点击回传白名单动作、Esc 回传收起 | 不判断悬浮/展开时机、不维护展开状态、不碰宠物窗口 |
| 视图 | `ui/src/pet/PetEntryFan.tsx` + `ui/src/pet/petEntries.ts`（新，阶段⑥） | 单层浅弧五个功能入口（对话/答题/面试/浏览器/设置）的固定顺序、图标、动作与浅弧抬升；只把点击交给上层 | 不判断场景或占用、不直接发 IPC |
| 视图 | `ui/src/pet/PetOffice.tsx` + `ui/src/pet/office/`（新，阶段⑤预览） | 办公室两级视图：办公区概览（按 mode 分组的 2.5D 房间卡片）与单办公区特写（工位、名牌、状态灯、收起）；`officeZones.ts` 只做分组投影 | 不拼场景、不算状态、不读会话内容、不改 layout |
| 视图 | `ui/src/pet/PetStage.tsx` | 单角色帧播放 | 不认识 actor/场景 |
| 视图 | `ui/src/pet/usePetSpeech.ts` + `PetBubble.tsx`（新，阶段③） | 主工位文本、revision 过滤、定时清空 | 不解析文本、不发 IPC |
| 纯规则 | `shared/src/pet/scene.ts`（新，`@answra/shared/pet` 导出） | `buildPetScene` / `applyPetActorDelta`（排序、主 actor 回落、增量应用） | 不 import Electron/React；不推导 state |
| 注册表 | `main/pet/actorRegistry.ts`（新） | `Map<actorId, { view, conversations }>`、per-actor revision、`report`/`release`/`snapshot`/`has` | 不 import Electron/窗口/文件；不拼 scene |
| 注册表 | `main/pet/petSpeechRelay.ts`（新，阶段③） | 气泡文本 per-actor revision 盖章 | 不解析文本、不碰窗口 |
| 规则 | `main/pet/petActionRouter.ts`（新） | 白名单 + `actorId` 必须命中注册表 → `forward`/`menu`/`entries`/`layout`/`ignore` | 不弹菜单、不碰窗口 |
| 编排 | `main/pet/petService.ts` | registry + controller + 设置 + scene intent 接线；`entries` 动作直接切换浮层入口，其余动作先收起浮层 | 不存 actor 数据结构、不写场景规则 |
| 窗口 | `main/pet/petWindowController.ts` | 宠物窗口生命周期与固定尺寸（single 128×156 / office 520×360）、角色锚点、40ms 光标轮询（仅穿透与离开收起）、点击切换入口状态、16ms 拖动轮询、鼠标穿透、驱动浮层、发 `Scene`/`Actor`/`Speech` | 不认识 actor 语义、不算 revision、不改自己尺寸来放气泡/入口 |
| 窗口 | `main/pet/petOverlayController.ts`（新，阶段⑥双窗口） | 独立 480×280 浮层的创建/显隐/定位/`PetOverlayView` 推送与 sender 校验 | 不认识 agent、场景或命中规则；宠物窗口尺寸与它完全解耦 |
| 菜单 | `main/pet/petMenu.ts`（新） | 右键菜单模板与弹出 | 不读注册表、不读会话标题 |
| 传输 | `main/pet/petIpc.ts` | sender 校验 + 调 shared 守卫 | 不含业务判断 |
| 持久化 | `main/pet/petStateStore.ts` | 开关/layout/anchor + 纯迁移函数 | 不读运行时状态 |

约束：

- 每个新文件只导出一个概念，目标 ≤150 行；`petService` 增行数的唯一理由是接线。超过就说明职责没拆干净。
- `actorRegistry`、`petScene`、`petActionRouter` 及 shared/ui 的纯规则文件**不得 import `electron`**，由 `apps/desktop/test/petLayering.test.ts` 扫 import 强制；这样它们能像 `petView.test.ts` 一样脱离 Electron 单测。
- `session/activityFacts.ts` 不再导出 `ACTIVITY_ACTORS`：bot id 是领域身份，迁到 `session/actorCatalog.ts` 的 `ACTOR_IDS`，避免事实层反向持有产品名录。
- `petService` 今天已有的 `revision` 变量删除；revision 只存在于注册表内，窗口控制器只透传。

#### 2.2 一次上报的写入路径

```text
领域 hook（chat / answer / interview）
  publishActivity(actorId, activity)        // 动态：正在做什么
  declareActor({ actorId, mode, conversationId })  // 占用：开着哪个会话
        ↓
app/useActorReports（唯一 join + selectPrimaryActor）
        ↓
pet/usePetPublisher（差分）
  Report / Release / SceneIntent            // 跨进程
        ↓
main/actorRegistry（revision / count / dominantPetState）
  → buildPetScene → Scene（全量）/ Actor（增量）
        ↓
pet/sceneReducer（per-actor revision 丢弃）→ PetWindowApp 渲染
```

任何一步都不反向读下一层：领域不知道桌宠，桌宠不知道领域，main 不知道产品模式。

### 3. single 与 office 是同一窗口的两种布局，互斥不并存

| 布局 | 尺寸 | 内容 | 何时 |
|---|---|---|---|
| `single` | `128 × 156` | 只有主 actor | 默认 |
| `office` | 由布局表派生（初始 `520 × 360`） | 全部办公区与工位 | 托盘/设置/动作展开，失焦或空闲自动收起 |

- 两者是同一个 `pet` 窗口的 `layout` 切换，不是两个窗口；切换时 `setBounds` 一次。
- `PET_WINDOW_SIZE` 保留，新增 `PET_OFFICE_SIZE`；尺寸只由 `layout` 派生，controller 与 `PetWindowApp` 都不写死宽高。阶段②只定义 `PetLayout` 与常量、布局恒为 `single`；真正的切换、`setBounds`、锚点迁移与办公室资产在阶段⑤。
- 办公室里的“自己”就是 `single` 形态那只，不引入第二套形象。
- 空闲工位不是空的：跑 `idle` 帧打盹，亮灯的工位跑 `working` / `error`。这是办公室观感的来源，不需要新增状态。
- 工位布局来自资产（`scripts/pet-assets/office.json`：背景图 + 工位槽位），不在组件里写死坐标。
- 持久化改为**锚点**模型：`state.json` 存角色右下角的屏幕点，窗口 bounds 由 `anchor + layout` 派生。`single` 向左上扩展气泡、`office` 向左下铺开，角色在屏幕上的位置都不变。旧 `position` 一次性迁移（`anchorVersion: 2`），迁移函数留在 `petStateStore` 并单测。

### 4. 点击链路：pet 窗口只发 actorId，映射留在受信一侧

```
pet renderer  → { type: "focus", actorId, conversationId? }
main          → 白名单 + actorId 必须命中注册表 → 原样转发主 renderer
主 renderer   → actorId → mode → panel；surfaces.openPanel(panel) + sessions.select(conversationId)
```

- `focus` 只是 `PetAction` 的一个 type，不单开 `Focus` 频道：它和 `menu` / `capture` / `settings` / `layout` 走同一条 sender 校验与 `ActionForwarded` 转发，多一条频道只会多一套白名单。
- **main 不做 `mode → panel` 映射。** `SurfacePanel` 是 `chat` / `interview` / `notes` / `settings`，没有 “exam”；把映射写进 main 等于让主进程认识产品词表，而且和 renderer 的 `MODES` 成了两份。main 只校验 `actorId` 是否在注册表里，然后原样转发；映射落在 `app/usePetFocus.ts` 一处。
- `PetAction` 白名单：`focus` / `menu` / `capture` / `chat` / `interview` / `browser` / `settings` / `layout`。所有带 actor 的动作必须同时校验 `actorId` 是注册表里的键；`layout` 带 `PetLayout`，由 main 写窗口状态；入口组直发的 `chat` / `interview` / `browser` 由 main 原样转发、renderer 在 `usePetFocus` 映射到面板或浏览器。
- 点击分支：1 个会话直接进详情；≥2 个弹原生菜单列会话（标题 + 相对时间）；0 个打开该 bot 最近一个会话或忽略。
- 详情永远在面板里。`pet` 窗口 `focusable: false` + `nonActivating: "always"` 的保护链不能破，所以办公室只能点、不能输入。

### 5. 气泡：独立 Speech 通道，场景内区域，不逐 token

- 新增一对频道：`Speak`（主 renderer → main）与 `Speech`（main → pet）。上游载荷是 `PetSpeechDraft { actorId, text, tone, final }`，下游 `PetSpeech` 多一个由 main 按 actor 单调盖章的 `revision`；与状态通道分开，状态每秒都可能跳，文本一轮一条，混用一个 `revision` 会让每次状态变化都重发正文。
- 领域只把正文发到中立事实层 `session/speechFacts.ts`（fire-and-forget，不快照）；投影与节流在组合根：`usePetSpeechPublisher` 调 `toBubbleMarkdown` 后交给 `createSpeechThrottle`，200ms 合并、`final` 立即发。`useConversationSpeech` 只收口本轮流式过的消息，并只取当前消息最后一个 text part（不拼接工具步骤前后的多段文本），切换会话或回放历史不产生气泡。领域不认识气泡，气泡不知道文本来源。
- `packages/ui/src/pet/speech.ts` 导出纯函数 `toBubbleMarkdown(text)`：把最新一段压成单行 Markdown，代码围栏压成 `[代码]`，标题/列表/引用/表格折叠为一行，图片只留 alt，裸 URL 去掉；加粗、斜体、删除线、行内代码与链接语法保留给 `PetBubble` 的 `react-markdown` + `remark-gfm` 行内渲染。气泡宽度贴合内容、最大 244px，超宽时裁剪开头露出最新末尾并在左侧补 `…`，不换行也不累积历史。
- 气泡与入口弧都在独立固定尺寸的 `pet-overlay` 浮层，不再让场景窗口 resize。`single` 的宠物窗口恒 128×156；贴边时只把浮层内容按 `contentShiftX` 平移，不移动角色、不改窗口尺寸；`office` 的气泡仍由宠物窗口直接画，也不 resize。同一条消息内的文本更新只替换气泡投影，不 resize 窗口。
- 气泡只渲染单行行内 Markdown（块级标签全部压成行内元素），不铺开多行正文，也不朗读；朗读属于 P1 的 TTS，用 `speaking` 事实接。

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
| ② | 契约与注册表：`PetActorReport` / `PetActorView` / `PetScene` / `PetSceneIntent`、`Report` / `Release` / `Scene` / `Actor`、per-actor revision、shared 的 `dominantPetState`、`actorRegistry` / `petScene` / `petActionRouter`、renderer 的 `actorCatalog` / `actorReports` / `sceneReducer` / `selectPrimaryActor` | shared + main + ui |
| ③ | 气泡：`Speech` 通道、`toBubbleMarkdown`、节流与浮层投影（不 resize 宠物窗口） | ui + main |
| ④ | 入口与多会话菜单：点击工位 `focus`、多会话原生菜单（1 会话直进、≥2 弹菜单、0 会话回落） | ui + main |
| ⑤ | 办公室：布局资产、工位渲染、`layout` 切换、性能采样器与降级 | 资产 + ui + main |
| ⑥ | 桌宠单层扇形功能入口：独立浮层承载入口弧与气泡，main 统一悬浮状态机、贴边只平移内容，逐步替代悬浮条 | ui + main |
| ⑦ | 悬浮条退场（规划） | ui + main |
| 后续 | 多并行聊天会话（会话注册表，独立 Note 评估，不阻塞以上阶段） | 会话层 |

① 必须先做，因为 ② 的注册表就是 ① 那张 Map 的扩展。③ ④ 可并行。⑤ 依赖 ②③④；⑥ 依赖 ⑤ 的办公室入口；⑦ 待 ⑥ 收口后推进。

② 内部按提交切成三步改，但三步落地为**同一个提交**：

- **②a 契约与 shared 规则**：`channels/pet.ts` 换载荷、`bridge.ts`/preload 改方法、`shared/pet/statePriority.ts`；`derivePetState` 与 `activityRank` 改为使用同一张优先级表。
- **②b 主进程注册表**：`actorRegistry` / `petActionRouter` + `petService` 接线 + `petIpc`；`layout` 恒为 `single`，行为与 P0 一致，只换内部模型。
- **②c renderer 消费**：`actorCatalog` / `actorReports` / `sceneReducer` / `usePetScene` / `PetWindowApp` / `useActorReports` / `useBotDirectory` / `usePetFocus`；删除 `aggregateActivity` 与单值 `publishPetState`。

拆成三个独立提交会产生“契约已换、生产者或消费者还是旧载荷”的中间态，旧 `petIpc` 校验器会把新载荷静默丢掉，正是风险一节描述的故障；因此按 a → b → c 的顺序改完，再用一个提交落地，保证每个提交都能运行。

阶段①已于 2026-12-14 落地：新增 `packages/ui/src/session/activityFacts.ts`（按 actor 键发布/订阅、快照引用稳定），聊天与答题共用 `packages/ui/src/app/chatActivity.ts` 的投影并在 `useConversationChat` 内发布，面试在 `useInterviewFeature` 内发布语音事实；`derivePetState` 收敛成 `(connection, activity)`，`aggregateActivity` 取代面板回调链，`ChatFeaturePanel.onActivity` 与 `FloatingBarApp.chatActivity` 已删除；`packages/ui/test/petBoundaries.test.ts` 强制 `pet/**` 不得反向依赖 `app/**`、`components/**`。其余阶段仍为提案。

阶段②已于 2026-12-14 落地：`PetActorReport` / `PetActorView` / `PetScene` / `PetActorDelta` / `PetSceneIntent` / `PetReleaseRequest` 替换单 actor 契约（`Report` / `Release` / `SceneIntent` / `Scene` / `Actor`），`shared/pet/statePriority.ts` 与 `shared/pet/scene.ts` 成为 main 与 renderer 共用的唯一规则；主进程新增 `actorRegistry`（`Set<conversationId>` + per-actor revision）、`petActionRouter`、`petMenu`，`petService` 退回接线；renderer 新增 `actorCatalog`（占用）与 `actorReports` / `actorState` / `sceneReducer` / `usePetScene`，信息流变为 `report 进、scene 出`。`derivePetState` 与 `activityFromConversation` 保持阶段①形状；`label` 只来自 `listBots()`。

阶段③已于 2026-12-14 落地，2026-12-15 随双窗口架构调整气泡落点，2026-12-16 修正气泡展示（入口收起时贴近宠物头顶 `bottom: 164px`，展开时让位 `192px`），2026-12-18 改为只取最新回复段并渲染单行 Markdown（超宽裁剪开头、左侧省略号，不再按字数截断）：`Speak` / `Speech` 频道与 `PetSpeechDraft` / `PetSpeech` 契约不变；`session/speechFacts.ts` 收领域原始文本，`useConversationSpeech` 只投影本轮流式过的 assistant 最后一个 text part 并补 `final`，`usePetSpeechPublisher` 在组合根做 `toBubbleMarkdown` 投影与 200ms per-actor 节流；main 的 `petSpeechRelay` 只按 actor 盖单调 `revision`。`single` 的气泡现在由 `pet-overlay` 浮层渲染：`petWindowController.setSpeech` 只记录文本、更新 `contentShiftX` 并推 `OverlayView`，宠物窗口尺寸恒为 128×156；`office` 的气泡仍由宠物窗口直接画（`Speech` 只在该布局下发）。9s 后同一路径收起浮层气泡。阶段④（入口与多会话菜单）为下一步。详见 [桌宠气泡只取最新回复段并渲染单行 Markdown](../../implemented/feature/2026-12-18-pet-bubble-markdown-latest-reply.md)。

阶段⑤的视觉预览已于 2026-12-14 落地，并在 2026-12-15 升级为 2.5D 两级视图（仅视觉，不是完整办公室）：`layout === "office"` 时 `PetWindowApp` 渲染 `ui/src/pet/PetOffice.tsx`，它只持有临时视图状态（概览 / 某个 `PetMode` 办公区），不改 main 的 layout、不加 IPC、不改变 `520 × 360` 窗口尺寸。进入办公室先看到「办公区概览」：`officeZones.ts` 把 `scene.actors` 按 `mode` 分进 `MODES` 派生的三个办公区（对话/答题/面试办公区，空区保留并显示「暂无助手」，不伪造 bot），三张带 `perspective` 轻微倾斜与悬浮浮起的 2.5D 房间卡片中直接列出每个 bot 的名字 + 状态灯 + 状态文案；点卡片时记录卡片中心为缩放原点，切到该办公区特写并用 CSS `scale` 从卡片位置推近（约 260ms，reduced-motion 下不动画）。特写内复用工位结构：该区 actor 最多 3 个，猫帧压在桌子图层后面形成“坐在桌后”的遮挡，名牌（名字 + 状态灯 + 文案）钉在桌子正面，`conversationCount > 1` 显示角标，超出的只报数；空工位保留降饱和的空桌；主工位用淡薄荷底光标记，气泡只属于本区 actor 且办公室不 resize；左上角常显「办公区概览」返回按钮，右上角「收起」发 `layout: single`。回到 single 或重新展开办公室都会重新从概览开始。美术资产在 `ui/src/pet/office/`：`room-conversation.png` / `room-exam.png` / `room-interview.png`（1040×720，SenseNova U1.6 Lite 生成的 2.5D 打开式房间剖面，米白 + 炭灰描边 + 灰绿，前景留空放工位）与 `desk.png`（品红底键色抠出的透明桌子 sprite，复用三间房）。阶段⑥之前入口曾是桌宠上常显的「办公室」文字按钮（发 `layout: office`），收起按钮发 `layout: single`；现已由悬浮单层扇形入口组取代（见下段），常驻徽章已删除。原先把入口只放在右键菜单里，实测失败：猫本体是 `-webkit-app-region: drag`，右键会被 Windows 当标题栏弹出系统菜单（移动/大小/关闭），而空闲时唯一能触发页面右键的绿色图标太小，用户找不到。因此入口仍须悬浮可见，右键菜单保留但不再是唯一路径。另修过一处真实布局塌陷：`base.css` 的 `body { height: fit-content }` 让办公室的绝对定位子项把高度算成 0，必须给 `html[data-surface="pet"]` 及 body/#root 还原 `width/height: 100%`。该 100% 修复又暴露了单桌宠回归：`PetWindow.css` 的 `.pet-window-root` 是 `auto 156px` 两行网格，无气泡时 `.pet-hit` 自动落进第 1 行，再被 `align-content: end` 顶到窗口上方（128×156 视口实测角色 rect y=-104，整只猫不可见），必须给 `.pet-hit` 显式 `grid-row: 2`，修后单桌宠 128×156 视口内角色正常可见。这是为了先看观感而做的预览，有意偏离正式方案的三处：工位仍用 flex 排布而不是 `office.json` 槽位资产；office 仍从角色盒向左上扩，不按 §3 的「向左下铺开」；`layout` 尚未持久化（重启回 `single`）。做正式办公室时按 §3/§5 补槽位资产、锚点迁移与性能采样器，不要把这份 flex 布局当最终定位。

阶段⑥（桌宠单层扇形功能入口）已于 2026-12-15 落地，并经历一次架构回退重做。`petEntries.ts` 固定顺序为「对话 / 答题 / 面试 / 办公区 / 浏览器 / 设置」，每个入口约 42×46（图标底座 + 短标签、玻璃表面、细描边、沿用令牌），间隔 4px、浅弧抬升 `[0, 6, 10, 10, 6, 0]`，弹出从 0.7 回弹到 1 并按 40ms 错开，悬停上浮放大并高亮描边、按下回落，`prefers-reduced-motion` 下直接出现；单击宠物只发 `{ type: "chat" }`，双击不再触发截图；`PetAction` 白名单新增 `chat` / `interview` / `browser`，办公区发 `layout: office`。

先按 §3 在**同一个 `pet` 窗口**里用 `petWindowSize(layout, { speech, entriesOpen, contentShiftX })` 瞬时扩窗实现，并加了同步 `SetEntriesOpen` 与 `Frame` / `Cursor` 频道、角色居中布局不变量消除跳位。**该方案已废弃**：透明 Electron 窗口的 `setBounds` 会先清掉旧绘制表面再按新尺寸重绘，CSS 居中只能修布局跳位，修不了窗口重绘带来的猫闪一下；用户实测「鼠标扫过宠物旁的对话图标仍会闪一下」。因此改为**双窗口解耦**，并一并删除 `SetEntriesOpen` / `Frame` / `Cursor` 三条通道与旧尺寸派生：

- 宠物窗口 `single` 恒 128×156、`office` 恒 520×360，只有布局切换才 `setBounds`；气泡与入口弧全部移到独立 `pet-overlay` 浮层，固定 480×280、底边对齐宠物窗口底边，从不 resize。宠物开启期间浮层原生窗口预热后常驻可见（透明、默认穿透），点击入口只更新 `PetOverlayView` 内容，不再反复 `show/hide`。
- 悬浮展开状态机与鼠标穿透由 main 唯一所有：`petWindowController` 每 40ms 轮询 `screen.getCursorScreenPoint()`，用 `petEntryFanHitRect` / `PET_HIT_*` 命中宠物盒或入口弧，150ms 展开 / 200ms 收起，直接切两个窗口的 `setIgnoreMouseEvents`；renderer 只投影视图并回传按钮动作。Esc 走 `OverlayDismiss` 由 main 收口，入口动作同样先 dismiss 再转发。
- 贴边只平移内容：`petEntryFanLayout` / `petSpeechLayout` 给出 `contentShiftX`，浮层 CSS 用 `--pet-shift-x` 平移气泡与入口弧，宠物本体与浮层窗口尺寸都不变。
- `office` 态隐藏浮层，气泡仍由宠物窗口直接投影（`Speech` 此时才发）。

真实 Chromium 布局测试 `packages/ui/test/browser/petLayout.browser.test.tsx` 覆盖固定 128×156 窗口内角色居中贴底、浮层 480×280 内六入口的浅弧/顺序/不重叠/贴边平移与气泡不遮挡；控制器单测覆盖命中计时、拖窗宽限、穿透、浮层显隐与贴边偏移，并断言宠物窗口 `setBounds` 不被调用。另修一处用户可见缺陷：`usePetFocus` 原先把 `interview` 入口只映射到 `openPanel("interview")` 而不切模式，`active`（`mode === "interview"`）为 false 导致面试引导未加载，落到标题「面试分身」的占位页；现改为与导航条共用 `handleModeChange`，`chat` / `interview` / `focus` 都先切模式再开面板，并补 `usePetFocus.test.tsx` 与模式选择器断言。

**规模取舍**：`petWindowController.ts` 超过 600 行，超过文件 400 行预算。这些职责共享同一份窗口内可变状态，抽离命中/计时/穿透/浮层同步会变成互相回调的两半，反而更难维护，因此暂不拆；待出现第三种窗口形态复用同一状态机时再按显式端口拆出（文件头注释同记此约定）。

Windows 11 实机交互已于 2026-12-15 由用户复验通过：悬浮展开 / 入口点击 / 气泡 / Esc / 办公室切换与展开入口时猫零闪动，面试入口进入面试页而非占位页。未收口：仅处理左右横向贴边，宠物贴近工作区顶部时浮层未做纵向夹取/补偿；P0 清单中的性能、多显示器、共享屏幕与打包托盘仍待实机验证。

### 死代码清理与边界测试补强（2026-12-15）

复核提案与代码一致性后清掉四处无消费者残留，不改产品行为：

- `petEntries.ts` 删除重复的 `PET_ENTRY_OPEN_DELAY_MS` / `PET_ENTRY_CLOSE_DELAY_MS`：真实计时取 `@answra/shared` 的同名常量，UI 副本没有消费者，留着会让“延迟改了多少”出现两个答案。
- `actorRegistry.ts` 删除 `conversationIds()` 及其单测断言：只为阶段④多会话菜单预留，当前无调用方；“不带 conversationId 的 report 不清空占用”改由 `conversationCount` 与 `snapshot()` 断言覆盖，语义不丢。
- `usePetFocus.ts` 删除可选回调 `selectConversation`：`FloatingBarApp` 未传，`focus` 动作带 `conversationId` 时今天只切模式开面板；阶段④接入选会话时再加。
- `petBoundaries.test.ts` 补齐 §2.1 强制手段的第三条：`session/*` 不得导入 `apps/` 或 Electron（前两条早已落地）。

`usePetPresentation` 的 hook 全仓无调用、`PetWindowApp` 直接用 main 盖章的 `primary.state`，导致 P0 承诺的 350ms 最短停留与 1.6s 完成态静默失效；`done` 帧与 CSS 都还在，全仓没有取消该行为的决策记录。本轮按用户决定保持现状、不接回也不删除，留待单独决策（恢复接线属行为变化，需另开 Note）。

### 交互收口：点击展开功能入口并暂时屏蔽办公区（2026-12-16）

产品复核后用户明确：悬浮桌宠自动展开入口误触严重，改为**点击桌宠才展开功能入口**；桌宠右下角对话图标直接**打开当前会话**；**办公区先屏蔽**，当前 2.5D 固定三房形态不合适。落地决定见[桌宠改为点击展开功能入口并暂时屏蔽办公区](../../implemented/feature/2026-12-16-pet-click-entries-and-hide-office.md)。

- `petEntries.ts` 收敛为五个功能入口「对话 / 答题 / 面试 / 浏览器 / 设置」（`lift: [0,6,10,6,0]`），`PET_ENTRY_FAN_WIDTH = 226`；对话同时保留在入口弧（发 `chat`）与右下角 `pet-open-badge`（快捷打开当前选中的聊天会话），两者职责不冲突：入口列表保持功能完整，图标只是快捷入口。办公区入口与右键菜单「办公室视图」勾选项删除；`PetOffice`、办公室资产与 `layout: "office"` 契约/测试保留但 UI 不可达，`layout` 初始仍为 `single` 且不持久化。
- 点击宠物展开入口不再闪：删除入口按钮从透明/缩放启动的挂载动画与 `order` 延迟；`petOverlayController.positionWindow` 只在边界变化时 `setBounds`（透明窗口重复 `setBounds` 会清绘制表面），首次显示前仍显式 `setBounds`（不信任构造参数坐标）；宠物 ready 即预热并常驻透明穿透的 `pet-overlay` 窗口，点击/收起只 `update` 内容视图，不 `show/hide` 原生窗口，浮层 `backgroundThrottling: false`。main 仍是视图与挂载唯一所有者。
- `PetAction` 新增 `{ type: "entries" }`，`resolvePetAction` 返回 `entries`，`petService.handleAction` 直接调用 `controller.toggleEntries()`，不经过 main renderer；入口点击、右键菜单与 Esc 仍先收起浮层，点击入口弧后对空不再悬停自动展开。`PET_ENTRY_OPEN_DELAY_MS` 删除，`PET_ENTRY_CLOSE_DELAY_MS = 200` 仅用于点击展开后光标离开宠物与入口弧的自动收起；`pollInteraction` 只维护命中与两窗穿透。
- 角色本体不再用 `-webkit-app-region: drag`（原生拖动区会吞掉 click），改成真实 `<button class="pet-character-button">`：指针位移 `< 4px` 抬起发 `entries`；达到阈值后发 `setPetDragging(true)` 经新增 `PetChannels.Drag` 到 main，main 以 16ms 轮询系统光标按抓取偏移 `setPosition` 挪窗，release 发 `setPetDragging(false)` 并持久化位置；拖动后的尾随 click 被抑制。状态标签也改为发 `entries`，右键菜单仍带主 actor。
- 拖动在 `setPosition` 前先用 `clampPetBoundsToDisplay`（`screen.getDisplayMatching` 所在显示器 `bounds` + 窗口内角色按钮 `PET_CHARACTER_BOX` + 面积钳制 `clampWindowBoundsKeepingVisibleArea`）夹取目标位置并跳过未变化的位置；桌宠允许贴边/部分移出屏幕（含压住任务栏），但角色按钮至少保留 20% 可见面积在显示器内（单边留 20px 条带，角落约 43×43px），保证可拖拽拉回且不会完全跑出屏幕。`move` 监听的越界兜底无条件生效，只处理外部移窗，不再与 16ms 拖动轮询互相回推；初始保存位置也按所在显示器同一规则钳制。修复记录见[桌宠拖动贴边不再闪烁并允许部分移出屏幕](../../implemented/bug-fix/2026-12-17-pet-drag-edge-flicker.md)。
- 自动化证据：`packages/ui/test/PetWindowApp.test.tsx` 覆盖点击/右键/4px 阈值拖动/尾随 click 抑制；`packages/ui/test/PetOverlayApp.test.tsx` 与 `browser/petLayout.browser.test.tsx` 覆盖五入口顺序、浅弧、贴边平移与气泡，并断言 `.pet-character-button` 为 `16,42` 起 `96×96`；`apps/desktop/test/petWindowController.test.ts` 覆盖预热带一个独立浮层窗口后只更新视图、点击不 resize 与不隐藏原生浮层、悬浮不自动展开、离开 200ms 收起、16ms 拖动与位置持久化、拖动时收起入口、贴边拖动按 20% 可见面积保留且不反复 `setPosition`、气泡可见时外部越界仍被钳回、只横向部分出屏不强制拉回以及副屏保存位置不被拉回主屏；`apps/desktop/test/windowLayout.test.ts` 覆盖面积钳制的单边与角落预期；`apps/desktop/test/petIpc.test.ts` 覆盖 `Drag` 仅接受 pet 窗口布尔载荷。真实 Windows 11 点击/拖动/误触/贴边拖回复验仍待用户确认。

## 模块边界

依赖方向固定为：

```
packages/shared/src/pet/statePriority.ts       状态优先级唯一实现（纯函数）
packages/shared/src/channels/pet.ts            契约（无 UI、无 React）
        ↑
packages/ui/src/session/activityFacts.ts       活动事实（不 import pet / 面板）
packages/ui/src/session/actorCatalog.ts        占用声明（不 import pet / 面板）
        ↑                       ↑
聊天 / 答题 / 面试领域（只声明+发布）   packages/ui/src/pet（纯规则 + 订阅 + 播放）
        \                      /
         packages/ui/src/app  唯一组合根：join、选主、拼 reports
```

| 从 → 到 | 允许 | 说明 |
|---|---|---|
| `pet/*` → `@answra/shared`、`shared/pet` | ✅ | 契约与状态优先级 |
| `pet/*` → `session/activityFacts` | ⚠️ 仅 `ConversationActivity` 类型 | `derivePetState` 的入参形状；不读快照存储 |
| `pet/*` → `session/actorCatalog` | ❌ | 桌宠只吃 `PetActorReport`，不读占用声明 |
| `pet/*` → `app/*`、`components/*` | ❌ | `petView.ts` 曾导入 `conversationMessage` 的违规项已清掉，不得回流 |
| chat / answer / interview → `session/activityFacts`、`session/actorCatalog` | ✅ | 只发布自己的事实与占用，不认识桌宠 |
| chat / answer / interview → `pet/*` | ❌ | 包括类型导入 |
| `session/activityFacts` / `session/actorCatalog` → `pet/*` | ❌ | 事实层不得反向依赖消费方 |
| `app/*` → 上述全部 | ✅ | 唯一组合根 |
| main `actorRegistry` / `petScene` / `petActionRouter` → `electron` | ❌ | 纯逻辑，必须能脱离 Electron 单测 |
| main `pet/*` → `capture/*`、`window.ts` | 仅经现有 facade | 不复制隐藏/恢复与置顶策略 |

强制手段：

- `packages/ui/test/petBoundaries.test.ts` 扩成三条：`pet/**` 不得导入 `app/**`/`components/**`/`session/actorCatalog`；`activityFacts` 与 `actorCatalog` 不得导入 `pet/**`；`session/*` 不得导入 `apps/` 或 Electron。
- 新增 `apps/desktop/test/petLayering.test.ts`：扫 import，断言 `actorRegistry.ts`、`petActionRouter.ts` 不出现 `electron` 与 `@answra/ui`。
- 若 biome 版本支持按路径覆盖，再补 `noRestrictedImports` 作为编辑器内即时反馈；扫描测试是底线，规则不落成检查就等于没有。

桌面 main 侧的边界沿用 P0 并加一条：`petService` 是主进程唯一入口，但它只做接线——注册表在 `actorRegistry`，场景规则在 `petScene`，动作白名单在 `petActionRouter`，窗口在 `petWindowController`，传输在 `petIpc`。`petService` 里再次出现 `Map`、revision 自增或 `mode` 判断，即视为拆分失败。

## 曾考虑的替代方案

- **保留面板回调链，只在 `FloatingBarApp` 里多接几个源：** 改动最小，但事实仍由子组件向上 `setState`，每加一个入口就多一层转发；`queued` 已经证明这条路会漏。舍弃。
- **让 pet 窗口直接订阅 `SessionFrame` 自己折叠：** 会引入第二套 transcript 折叠与恢复语义，且 pet 不知道当前模式与活动会话。舍弃，办公室只吃 `ActorSnapshot`。
- **工位绑定会话，而不是 bot：** 每个会话一只桌宠，位置稳定性和空间记忆都保不住，同一个 bot 的两个会话长得一模一样、无法区分；会话数无界还会让办公室持续变长。改为工位绑定 bot，会话聚合成角标 + 菜单。
- **把注册表、revision、场景拼装、动作白名单全写进 `petService.ts`：** 阶段②的东西加起来够写 400 行，一个文件同时知道 actor、窗口、菜单和持久化，等于把 P0 的回调链换成一个上帝对象。改为按“注册表 / 场景 / 动作路由 / 窗口 / 传输”拆文件，`petService` 只接线。
- **在 `FloatingBarApp` 或 `petView` 里写 `actorId → mode → label` 表：** 组合根会变成产品名录的第二份副本，新增 bot 必须改桌宠代码；bot 名已经在 `BotSummary` 里，应由 `useBotDirectory` 查表。`pet` 域只认 report 的 `label` 字段。
- **让 main 解析 `mode → SurfacePanel`：** `SurfacePanel` 没有 “exam”，映射一旦进 main，主进程就要认识产品词表，并与 renderer 的 `MODES` 分叉。改为 main 只校验 `actorId` 并转发，映射留在 `app/usePetFocus`。
- **renderer 与 main 各写一套状态优先级：** `derivePetState` 的 if 顺序与主进程聚合用的 rank 一旦分开维护，新增状态必定只改一处。改为 shared 的 `PET_STATE_PRIORITY` + `dominantPetState`，两边都调它。
- **让 pet 窗口直接读 `actorCatalog` 自己拼场景：** pet 会重新认识“当前模式/会话占用”，等于把组合根搬进消费端；主 actor 规则也会和 renderer 分叉。改为 report 进、scene 出。
- **办公室常驻大窗：** 省掉展开/收起逻辑，但常驻一块 `520 × 360` 的透明置顶窗会持续参与合成与 z-order 维护，隐私面也变大。改为 `single` / `office` 互斥切换。
- **真 WebGL 3D（Three.js / R3F）：** 需要新建 3D 房间模型与 3D 角色资产管线；现有 19 帧猫是 2D PNG，只能做 billboard 纸片，仍然不是真 3D 角色；透明置顶窗口里常驻 WebGL 画布在 Windows 上有合成/GPU 风险，名牌/气泡/可访问性还要和 3D 投影同步。改为 2.5D 生成房间剖面 + CSS 透视/缩放过渡，保留后续只换渲染层的可能。
- **在同一个 `pet` 窗口里瞬时扩窗放气泡/入口：** 省一套窗口生命周期，但透明窗口 `setBounds` 会清旧绘制表面再重绘，鼠标扫过宠物时猫必闪一下；同步 `SetEntriesOpen` + 角色居中布局只能消除布局跳位，消除不了重绘闪烁。改为独立 `pet-overlay` 固定窗口，只显隐/平移、不 resize，宠物本体零重绘；代价是多一个窗口的生命周期、位置跟随与截图隐藏链，已由 `petOverlayController` 收口。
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
  - 回复时主 actor 上方出现贴近头顶的文本气泡，超长保留末尾并自动滚到底部，代码块被折叠成文字。
  - 展开办公室后 `single` 形态的桌宠不重复出现。
- 自动化验证：
  - `packages/shared/test/petStatePriority.test.ts`：优先级表覆盖全部 `PetState`，`dominantPetState` 在并列/空集合下的确定性。
  - `packages/ui/test/activityFacts.test.ts`：按 actor 发布/取消、快照不可变、订阅通知。
  - `packages/ui/test/actorCatalog.test.ts`：占用声明的 upsert/移除、同一 actor 换会话、`ACTOR_IDS` 与 `activityFacts` 的键一致。
  - `packages/ui/test/petView.test.ts`：`derivePetState(connection, activity)` 优先级与 shared 表一致；`selectPrimaryActor` 的“当前模式 → 最近活跃 → 稳定默认”三分支。
  - `packages/ui/test/petActorReports.test.ts`：facts + catalog + 连接 join 成 report；无占用不产 report；`label` 在目录缺失时回落 `mode` 文案。
  - `packages/ui/test/petSceneReducer.test.ts`：per-actor revision 丢弃、增量先于全量、`view: null` 移除、重复 actor 幂等。
  - `packages/ui/test/petSpeech.test.ts`：`toBubbleMarkdown` 的代码块/行内 Markdown/链接/图片/块级压平/空白处理。
  - `packages/ui/test/speechThrottle.test.ts`：per-actor 200ms 合并、`final` 立即发、dispose 丢弃。
  - `packages/ui/test/speechFacts.test.ts`：领域文本只转发给当前订阅者，不保留历史。
  - `packages/ui/test/usePetSpeechPublisher.test.tsx`：投影 + 节流 + 开关关闭不订阅。
  - `packages/ui/test/useConversationSpeech.test.tsx`：流式增量、收口只发一次、切换会话不回放历史、错误语气。
  - `packages/ui/test/PetWindowApp.test.tsx`：per-actor revision 丢弃、布局切换、`focus` 动作只带 `actorId`、非主工位文本不显示；办公室先渲染三个办公区概览与 bot 状态、点卡片只显示该区 actor、返回概览、点击工位发 `focus`、收起发 `layout: single`、气泡只属于本区 actor；单击与右键都只发 `chat` / `menu`，双击不截图，Esc 交给 main；不再断言悬浮/入口/气泡（已上移到浮层与 main）。
  - `packages/ui/test/PetOverlayApp.test.tsx`：浮层只投影 `PetOverlayView`——六入口顺序与动作、气泡与同视图的 `--pet-shift-x`、main 推空视图即清空、Esc 回传 `dismissPetOverlay`。
  - `packages/ui/test/usePetFocus.test.tsx`：`chat` / `interview` / 面试 actor 的 `focus` 先切模式再开面板，`capture` / `browser` / `settings` 各走专用入口。
  - `packages/ui/test/officeZones.test.ts`：按 `MODES` 固定顺序分组、空办公区保留且不伪造 bot。
  - `packages/ui/test/browser/petLayout.browser.test.tsx`（真实 Chromium）：固定 128×156 宠物窗口内角色居中贴底；固定 480×280 浮层内单层六入口全在视口、互不重叠、顺序与浅弧正确，贴边 `contentShiftX` 整体平移且仍在视口内，气泡与入口弧不重叠且随同一偏移移动。
  - `packages/shared/test/petActions.test.ts`：`PetAction` 白名单新增 `chat` / `interview` / `browser` 与 `PetOverlayView` 校验。
  - `apps/desktop/test/petWindowController.test.ts`（续）：宠物窗口尺寸恒 128×156、展开/收起浮层不触发 `setBounds`、办公室态隐藏浮层、光标命中 150ms 展开 / 200ms 收起、拖窗宽限、穿透切换与左右贴边 `contentShiftX` 正负偏移。
  - `apps/desktop/test/petOverlayController.test.ts`：480×280 固定窗口、按锚点定位、`PetOverlayView` 推送与 sender 校验、显隐与 office 隐藏。
  - `packages/ui/test/FloatingBarApp.pet.test.tsx`：不再经 `onActivity` 回调仍能发布；主 actor 选择规则。
  - `apps/desktop/test/actorRegistry.test.ts`：1 actor : N conversations 聚合、`conversationCount`、per-actor revision 单调、`release` 带/不带 `conversationId` 的两级移除与幂等、空集合不删除工位。
  - `packages/shared/test/petScene.test.ts`：`PetSceneIntent` 失效时的确定性回落、增量应用的排序与移除。
  - `packages/shared/test/petSpeech.test.ts`：气泡草稿校验、固定布局尺寸派生、`petEntryFanLayout` / `petSpeechLayout` 的居中/左右贴边/部分夹取、入口命中矩形与 CSS 几何一致。
  - `apps/desktop/test/petSpeechRelay.test.ts`：per-actor revision 盖章与字段透传。
  - `apps/desktop/test/petActionRouter.test.ts`：未知 `actorId` 被忽略、`focus` 必须命中注册表、`layout` 只接受 `PetLayout`、新增 `chat` / `interview` / `browser` 原样转发。
  - `apps/desktop/test/petIpc.test.ts`：新增频道的 sender 校验、`Release` 幂等、`Speak` 只接受合法草稿、`OverlayDismiss` 只接受两个 pet 自有窗口。
  - `apps/desktop/test/petStateStore.test.ts`：开关/位置持久化、坏文件回落、非整数位置拒绝（`anchorVersion` 迁移仍属阶段⑤）。
  - `apps/desktop/test/petWindowController.test.ts`：布局切换 `setBounds`、office 态不参与秒级 nudge、气泡 9s 收起且从不改宠物窗口尺寸、按保存锚点创建、贴边 `contentShiftX` 推送与浮层显隐。
  - 边界检查：`pet/**` 不得导入 `app/**`、`components/**`、`session/actorCatalog`；事实层不得导入 `pet/**`；main 纯规则文件不得导入 `electron`。
  - 门禁：`pnpm verify`、`pnpm notes:check`、`pnpm roadmap:check`。
- 需要的实机验证（Windows 11）：
  - 办公室展开 60s，`requestAnimationFrame` 丢帧率 < 1%，主进程 CPU < 3%。
  - 鼠标在办公室窗口上持续移动时，主进程 CPU 不高于静止时 +1%，且不出现穿透闪烁。
  - 开关办公室 20 次，renderer/GPU 进程内存无单调增长。
  - 隐身开启/关闭两种状态下，办公室均不出现在自有截图与共享屏幕中。
  - 多显示器与不同 DPI 下，`single` ↔ `office` 切换后角色屏幕位置不漂移。

## 风险

- **契约是破坏性变更。** `PetView` / `PetWindowState` / `PetChannels.State` / `PetChannels.Publish` / `PET_ACTIONS` 会被替换或改名，desktop 与 ui 必须同一次提交改完。最危险的不是编译失败，而是 `petIpc` 的“不合法就 return”：旧校验器会把新载荷静默丢掉，表现为桌宠不动、控制台无错误。验证时必须覆盖“新旧载荷混用被拒绝且不静默”的用例，并在开发态提示需要重启 Electron（热重载会残留旧 preload）。
- **`anchor` 迁移可能让老用户桌宠跳位。** 旧文件存的是窗口左上角，换算成角色锚点只能近似；迁移失败必须回落到默认位，不能抛错导致开关读不出来。
- **`primaryActorId` 有两处决策。** 产品规则只在 `ui/pet/actorState.ts`；main 的 `buildPetScene` 只做“intent 缺失或 actor 已释放时确定性回落到第一个 actor”的机械兜底。若 main 开始判断“当前模式”，这条边界就破了，必须当作评审阻断项。
- **两套事实层可能不同步。** `activityFacts`（正在做什么）与 `actorCatalog`（开着哪个会话）由同一个领域 hook 分两个 effect 发布，可能出现“有活动无占用”或反之。`actorReports` 以 actorId 合并：活动覆盖默认工位，占用缺省时仍产出一条 `idle` report；`actorCatalog.test.ts` 固定键一致性。
- **answer profile 没有聊天域。** 办公区集合必须由可用 feature 派生（`__ANSWRA_FEATURE_*`），不能写死三个区，否则独占安装包会渲染空区。
- **办公室资产成本。** 背景图 + 每 bot 3 套帧仍随 bot 数增长；`office.json` 与出图脚本要能只重出变化的部分。
- **透明大窗在部分显卡驱动上的合成开销未知。** 只能在实机测；降级链是兜底，不是替代测量。
- **多并行聊天会话不在本提案内。** 办公室初期最多 3 个工位（聊天 / 答题 / 面试各一）；“同时看 N 条并行聊天”需要会话注册表，必须单独评估。
- **`primaryActorId` 规则是产品判断。** 当前模式优先可能让用户觉得“我明明想看面试，桌宠却在聊天”，需要实机观察后再调，先把规则写成纯函数便于替换；建议加一个 `ANSWRA_PET_*` 开发开关切换策略做对比。
