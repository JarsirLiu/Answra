# Note：多 Bot 交接的分层契约与加固

状态：提案

本 Note 是 [多 Bot 同会话注册、发现与交接](2026-11-11-multi-bot-session-registry-and-handoff.md) 的加固补充，不替换其总体方案。前者回答「交接应该长什么样」，本 Note 回答「现有代码怎么收成领域分层、层与层之间怎么解耦、按什么顺序加固」。两者冲突时以本 Note 的分层契约为准，并在实施后回写前一 Note。

## 问题

交接链路已经落地在 Conversation 域（`TurnHandoff` + 同 Turn 换 Bot），但当前实现存在三类「承诺没有落实」的问题，且都不是靠再加一层框架能解决的：

1. **隐式事实**：交接没有独立类型，靠「`role=assistant` + `audience.kind="bot"` + `audienceAgentId`」的组合在各处隐式识别。识别规则散落在 store、`sessionTurns`、UI、统计里，任何一个新 writer 漏设字段就会被当成普通助手消息。
2. **控制与写入没有分层**：`turnExecutor` 既做决策又调 `recorder`，`recordHandoff` 又连续调用三次 store（收口源、写交接、开目标占位），中间没有事务边界；「谁有权交接」同时散在 `application.ts` 的 `authorizeHandoff` 和 store 的参与者校验里。
3. **领域边界模糊**：`core/team` 与 `core/transcript` 各写一份任务长度常量；`stepBinding` 丢弃 `BotTurnResult.kind`；UI 完全不读作者/受众；面试域用了一套未注册的 `visibleTo team:"interview"` 假接线。

根因是同一件事被多个层各写一半，缺少一条「每个层只拥有一种事实、依赖只朝一个方向」的契约。加固的目标是补上这条契约，并让现有代码逐步收敛到它，而不是新增交接框架。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/schema/conversation.ts`、`packages/shared/src/schema/session/item.ts`：消息/条目形状、交接判定 helper、任务长度上限。
  - `apps/agent/src/core/transcript/memoryStore.ts`、`store.ts`：交接的原子写入与不变量。
  - `apps/agent/src/core/transcript/projection.ts`：目标 Bot 视角投影。
  - `apps/agent/src/core/bot/directory.ts`：参与者 + 发现 ACL 的统一授权。
  - `apps/agent/src/core/team/handoff.ts`：交接任务的纯策略与稳定错误码。
  - `apps/agent/src/core/session/turnExecutor.ts`、`itemRecorder.ts`、`scheduler.ts`、`sessionTurns.ts`：唯一控制点、写入漏斗、队列与恢复。
  - `apps/agent/src/conversation/application.ts`、`stepBinding.ts`：领域编排与交接结果解析。
  - `apps/agent/src/bots/general/*`、`apps/agent/src/conversation/profiles/*`：目录注入与 `result()` 产出。
  - `packages/ui/src/app/conversationView.ts`、`conversationItems.ts`、`components/chat/conversationMessage.ts`：作者/受众/交接投影。
  - `apps/agent/src/interview/agentFactory.ts`：删除未注册的可见性假接线。
- UI/进程/协议/持久化表面：
  - `packages/ui` 视图模型（`ConversationViewMessage`）与渲染；desktop 只透传 snapshot，不新增字段来源。
  - 持久化仍是 `session_items`（`payload.kind="text"` + `audienceAgentId`），本 Note 不新增表。
- 相关 Note：
  - [多 Bot 同会话注册、发现与交接](2026-11-11-multi-bot-session-registry-and-handoff.md)
  - [Bot 目录与会话参与者选择](2026-11-12-bot-catalog-and-conversation-selection.md)
  - [面试向导、候选人与演练三 Agent 分工](2026-11-11-interview-three-agent-boundaries.md)
  - [领域 Agent 模块注册与面试链路归属](../../implemented/architecture/2026-11-07-domain-agent-module-registration.md)
  - [core transcript 抽取](../../implemented/architecture/2026-11-08-core-transcript-store.md)

## 提案

### 0. 三条硬边界（先定判据）

1. **交接是控制结果**，不是工具调用、不是新 Turn、不是新会话、不是嵌套 run。
2. **交接事实只有一份**：transcript 里一条 `assistant` 消息（`authorAgentId=来源`、`audience={kind:"bot",agentId:目标}`）。模型上下文里的 `user` 角色是投影，不落库；durable 只存一条 `payload.kind="text"` 的条目。
3. **面试的阶段切换与同会话交接继续分开**。面试三 Bot 三会话走 `InterviewApplication`；Conversation 的 `TurnHandoff` 不借道面试，面试也不借道 `ConversationApplication`。

每条后续决定都用这三条验证：违反任一条即为越界。

### 1. 领域分层契约（本 Note 的核心）

每个层只拥有一种事实，依赖只朝一个方向。下表是「谁拥有什么、能依赖谁、绝不能做什么」：

| 层 | 拥有的唯一事实 | 允许依赖 | 禁止 |
| --- | --- | --- | --- |
| `packages/shared` | 跨进程契约：消息/条目形状、`isHandoff*` 判定、任务长度上限 | 无业务包 | 放任何策略、默认值语义或领域 prompt |
| `core/transcript` | 持久化事实：消息、条目、`activeAgentId`、原子 write port | `shared` | 判断 Turn 语义、做恢复决策、读 Bot ACL |
| `core/agent` | Bot 定义、run 生命周期、`result` 端口 | `shared`、`core/transcript`（只读上下文） | 写 transcript、持有 store、切换 Bot |
| `core/bot` | 身份、目录、发现 ACL | `core/agent` 类型、`shared` | 持有 store、创建 run、定义 prompt |
| `core/team` | 交接纯策略：任务校验、错误码、目录渲染 | `shared` | 持有 store、调 AI SDK、定义领域 prompt |
| `core/session` | Turn/Step 编排、唯一换 Bot 点、写入漏斗 | `core/agent`、`core/transcript`、`core/team`(纯) | 写领域 prompt、复制 turn/queue 状态 |
| `conversation` | 领域编排：step 绑定、授权注入、提交/入队 | `core/*` | 复制 store/turn 语义、让 renderer 注入 |
| `interview` | 面试领域用例与阶段状态机 | `core/*` | 借道 `ConversationApplication` 或 `TurnHandoff` |
| `packages/ui` | 渲染投影：`ConversationView` | `shared` | 推导状态、补造交接、展开其他 Bot 的工具 |
| `apps/desktop` / `apps/cli` | 宿主适配：IPC、进程、快照转发 | `agent`(公开入口)、`shared` | 决定 Bot 身份或交接目标 |

依赖方向（箭头即允许的 import 方向）：

```text
shared  ←  ui
shared  ←  core/*
core/agent + core/transcript + core/team  ←  core/session
core/session + core/bot + core/*  ←  conversation
core/*  ←  interview
conversation / interview  ←  host (apps/agent)
host  ←  desktop / cli
core/*  ─╳→  conversation / interview   （core 永不向上 import 领域）
```

落层判据（改代码前先回答）：

| 问题 | 落在 |
| --- | --- |
| 是跨进程可见的类型/常量/判定函数？ | `shared` |
| 是「消息/条目应该长什么样」的持久化不变量？ | `core/transcript` |
| 是「谁能发现谁、谁允许交给谁」？ | `core/bot` |
| 是纯输入 → 输出的交接策略（校验/错误码/渲染）？ | `core/team` |
| 是「一个 Turn 里什么时候换 Bot」？ | `core/session/turnExecutor` |
| 是「本领域怎么组装 prompt/工具/结果」？ | `conversation` 或 `interview` |
| 是「用户看到什么」？ | `packages/ui` |

任何改动如果同时改动两个层的「唯一事实」，先拆分再动笔；不允许在一个 PR 里让两个层互相写对方的字段。

### 2. 事实层：把隐式约定变成显式类型（`shared`）

- 新增 `isHandoffMessage(message)` / `isHandoffItem(item)`，作为全仓唯一判定：`role === "assistant"` 且 `audience?.kind === "bot"`（条目为 `payload.kind === "text"` 且 `audienceAgentId !== undefined` 且 `authorAgentId !== undefined`）。store、`sessionTurns.handoffCount`、模型投影与 UI 一律改走 helper，不再各自写条件。
- `conversationMessageSchema.superRefine` 收紧：`audience.kind === "bot"` 必须同时满足 `role === "assistant"`、有 `authorAgentId`、`status === "complete"`、`parts`/`images` 为空、`text` 非空且不超过上限。
- 任务长度上限收到 `shared`（例如 `MAX_HANDOFF_TASK_CHARS`），`core/team/handoff.ts` 与 `memoryStore.ts` 删除各自的 `32_000`，改为引用同一常量。这是当前最直接的「一个事实两处定义」缺陷。
- 本层只放形状与判定，不放「非法时怎么失败」——失败策略在 `core/team`。

### 3. 授权层：一次判定，fail-closed（`core/bot`）

- `assertCanHandoff` 先校验目标在会话参与者内（失败 `handoff-target-not-participant`），再校验 `discovery.visibleTo`（失败 `handoff-target-invisible`）；拒绝以 `HandoffDeniedError` 携带稳定 `code` 与中文文案。
- **删除 fail-open**：`application.ts` 不再用 `snapshot.participantAgentIds ?? this.catalog.ids()` 兜底；缺名单传空数组，交接直接拒绝。
- store 的参与者校验同样 fail-closed：会话没有参与者名单时，`recordHandoff` 拒绝写入，作为最后防线。
- `authorizeHandoff` 仍由 `application` 注入，但规则只在 `core/bot`：`application` 不内联 ACL 判断。

### 4. 策略层：纯函数 + 稳定错误码（`core/team`）

- 把 `turnExecutor.ts` 里的 `normalizeHandoff` / `validateHandoff` 移到 `core/team/handoff.ts`，返回判别式结果：

  ```ts
  type HandoffDecision =
    | { ok: true; toAgentId: string; task: string }
    | { ok: false; code: HandoffErrorCode };
  ```

- 错误码固定（内部判定用；`turn-end.errorText` 仍由 `handoffErrorText` 映射中文，避免 UI 显示裸码）：

  ```text
  handoff-target-invalid
  handoff-self
  handoff-target-invisible
  handoff-target-not-participant
  handoff-task-invalid
  ```

- `core/team` 不 import store、不调 AI SDK、不写领域 prompt；它只回答「这份任务合法吗、这个目标允许吗」。

### 5. 控制层：唯一出口（`core/session`）

- `turnExecutor.run()` 仍是唯一换 Bot 点：读 `result.handoff` → 调 `core/team` 决策 → 成功则 `recorder.recordHandoff` 并换 `agentId`/`messageId`；失败即 `done("failed","handoff-failed", handoffErrorText(code))`。`turnExecutor` 不再内联归一化与文案表。
- `stepBinding.resolveHandoff` 对 `BotTurnResult.kind` 做穷尽 `switch`，不再直接读 `result.to` 丢弃 `kind`；新增 kind 时类型检查会强制处理。
- 状态所有权不变：`turnExecutor` 不写 transcript 事实，只调用 `recorder`；不复制 Turn/queue 状态。

### 6. 写入层：原子交接（`core/transcript`）

`itemRecorder.recordHandoff()` 原先连续调用 `finishSessionAssistant` → `appendHandoffMessage` → `beginSessionAssistant` → `appendDrafts`，产生多次持久化与多次 snapshot，崩溃窗口会出现半写状态。加固为：

- `ConversationStore` 增加原子 `recordHandoff({ sourceMessageId, nextMessageId, id, fromAgentId, toAgentId, task })`：
  - 校验源消息确实是当前活动消息，否则抛出「交接源不是当前活动消息」；
  - 收口源 assistant、写入交接消息、开目标占位、切换 `activeAgentId` 在同一 mutation / 同一 SQLite 事务内完成；
  - 只推一次 snapshot。
- `beginSessionAssistant` 的交接前置不变量不再需要：生产路径只有一个 `recordHandoff` 入口，旧方法已删除，避免第二条写交接的绕行路径。
- `itemRecorder.recordHandoff` 退化为「授权一次 + 调原子 store + 写 `handoffItemDraft`」，不再自己拆三次 store 调用。
- 不新增表、不新增第二份 transcript；`payload.kind` 仍为 `text`，靠 `isHandoffItem` 识别。

### 7. 投影层：两条路径都要带归属（`core/transcript` + `packages/ui`）

- 模型投影（`core/transcript/projection.ts`）规则不变：目标视角为 `user` + `【来自X的交接】`，来源视角为 `assistant`，其他 Bot 隐藏。
- UI 视图（`conversationView.toViewMessage` 与 `conversationItems.foldSessionItemFrame`）目前都丢弃 `authorAgentId`/`audience`。加固：
  - `ConversationViewMessage` 增加 `authorAgentId`、`authorName`、`isHandoff`；
  - 交接消息默认折叠、不展示 `task` 正文；单 Bot 会话不显示标签；
  - UI 不推导交接/当前 Bot，只消费 `shared` 的事实与 snapshot。
- 目标：交接正文永远不进入用户可见文本，其他 Bot 的 `tool`/`reasoning` 不泄露。

### 8. 领域编排与模型路径（`conversation`）

- `submitTurn` 仍以提交时的 owner 通过校验，但排队 Turn 真正启动时由 `TurnScheduler.resolveAgentId` 读取 `store.activeAgentId` 解析接待 Bot（`SessionRuntime` 注入）；提交后发生交接，排队消息归新 owner。`scheduler` 不直接读 store，只保留窄回调。
- `visibleBots` 目前只用于 ACL，从不进 prompt；`result()` 在生产也无实现。加固顺序：先把可见目录放入 `ConversationAgentInput`，由 Bot profile 渲染；再只对 `visibleBots.length > 0` 声明 `result`；最终用一次 `generateObject` 产出 `{ handoff: { to, task } | null }`，`to` 用可见 Bot ID 的 `z.enum`，运行时再过一次 `assertCanHandoff`。推理失败按普通回复，模型给出非法目标则按 `handoff-failed` 失败，不静默吞掉。

### 9. 面试边界（`interview`）

- `interview/agentFactory.ts:40` 的 `discovery: { visibleTo: { kind: "team", teamId: "interview" } }` 是未注册的假接线：没有 `interview` 团队，也没有校验会检查它。**P3 决定**：若保留阶段切换，删除该字段或改成真实注册；若未来把面试文本接入 team loop，则单独立项，音频路径不进入。
- 面试三 Bot 继续走 `InterviewApplication`，不经 `ConversationApplication`。

### 10. 交付顺序（每阶段独立可审查）

**P0（不改行为，先立契约）**
- `shared`：`isHandoff*` helper、schema 收紧、唯一任务长度常量。
- `core/team`：策略函数归位 + 稳定错误码。
- 空占位修复：交接后立刻 steer 时，目标是空 assistant 占位，`finishSessionAssistant(completed)` 会留下空消息；修复并补测试。
- 修正 `.agents/skills/answra-arch/bots.md` 中「写 `turn-handoff` 事实」这类与代码不符的描述。

**P1（语义加固）**
- store 原子 `recordHandoff`；ACL fail-closed；队列 Turn 的接待 Bot 解析。
- 补取消/崩溃/steer 紧邻交接的不变量测试。

**P2（接通产品）**
- 模型 `result` + 目录 prompt；UI 投影；多成员团队注册；`team-send` 端到端。

**P3（面试边界）**
- 删除或修正面试的假可见性；决定是否让面试文本进入 team loop。

## P1 落地记录（2026-12-14）

| 项 | 位置 | 行为 |
| --- | --- | --- |
| 原子交接 | `core/transcript/store.ts`、`memoryStore.ts`、`core/session/itemRecorder.ts` | `recordHandoff` 一次 mutation 完成收口源、写交接、开目标占位、切 owner；任何校验失败都不改快照 |
| ACL fail-closed | `core/bot/directory.ts`、`conversation/application.ts` | 目标必须在参与者名单内；缺名单传空数组直接拒绝；`HandoffDeniedError.code` 区分 not-participant / invisible |
| 排队 Turn 接待 Bot | `core/session/scheduler.ts`、`sessionRuntime.ts` | 用户 Turn 启动时读 `store.activeAgentId`；Turn 投影同步更新 `agentId` |
| 取消 / 崩溃不变量 | `test/core/session/sessionRuntime.test.ts`、`test/core/transcript/sqliteConversationStore.test.ts` | 交接链取消后排队消息由新 owner 接待；SQLite 重开后 owner 与参与者名单保持 |
| 折叠同形 | `packages/shared/src/schema/session/fold.ts` | 交接条目折回时仍是「`complete`、无 `parts`、正文为 `task`」的同一形状；实时写与重启折叠不会出现两套消息结构 |

错误码词汇统一在 `packages/shared/src/schema/conversation.ts` 的 `HandoffErrorCode`。策略层只产出 3 个 decision code；ACL 与存储边界各自抛出可直接展示的中文原因，`turn-end.errorText` 不出现裸码。存储边界另外复核「不能交给自己」「任务长度」，这是分层导致的刻意双保险，不是第二套判定来源。

单个会话的 Turn 串行执行，交接不可能并发：`recordHandoff` 只面对「当前活动 Turn 的一条活动消息」，不需要为并发交接设计隔离或重试；跨 store 与 items 的崩溃窗口是唯一残留边界（见第 6 节）。

## 模块边界

本 Note 的模块边界即第 1 节的契约表，额外强调三点：

- **`core` 永不向上依赖领域**：`core/session`、`core/transcript`、`core/agent`、`core/bot`、`core/team` 都不 import `conversation`/`interview`。领域只组合 core。
- **`shared` 不含策略**：只放形状、判定函数、上限常量；「非法怎么办」在 `core/team`，「怎么展示」在 `ui`。
- **单一事实源**：交接事实只有 `core/transcript` 的那一条消息/条目；`activeAgentId` 只由 store 写；Turn 投影只由 `sessionTurns` 算；UI 只渲染不推导。

## 曾考虑的替代方案

- **新增 `handoff` 条目 kind 或 `ConversationMessage.kind`：** 舍弃。会与现有 `payload.kind` 词汇冲突，并需要迁移历史条目；用 `isHandoffMessage`/`isHandoffItem` 把隐式组合集中到一个判定函数即可，避免第二套词汇。
- **保留 `recordHandoff` 三次 store 调用，靠重试补偿半写：** 舍弃。重试无法保证「收口源 + 写交接 + 开占位 + 切 owner」的原子性，反而制造重复交接；一次事务是唯一能证明不变量成立的方式。
- **把 ACL 放进 `core/transcript`：** 舍弃。store 只拥有持久化事实，发现关系属于 `core/bot`；混入会让 transcript 依赖目录与团队。
- **让 `turnExecutor` 自己拼装错误文案与 ACL：** 舍弃。控制层应只做「成功/失败」的分支，校验与文案属于策略层，混入会让同一规则出现第二份。
- **让 UI 从 `audience` 反推「这是交接」并自行折叠：** 舍弃。判定属于 `shared`/投影，UI 重复推导会在字段演进时漂移。
- **把面试三 Agent 改成同会话交接：** 舍弃（P3 待决）。会改变实时音频的 turn/阶段语义，且与「阶段切换」是两套机制；音频路径明确不进入。
- **为排队消息保留「提交时 Bot」语义：** 舍弃（建议）。交接后由旧 Bot 接待会让归属与当前 owner 矛盾；改为 Turn 启动时解析并在提交时校验 owner。

## 验收标准

- 可观察结果：
  - 同一 `turnId` 内可有多条 `assistantMessageIds`，`handoffCount` 正确，且不产生新 Turn。
  - 交接消息对用户折叠、对目标 Bot 为 `user`、对其他 Bot 隐藏；`task` 不出现在用户可见文本。
  - 缺 `participantAgentIds` 的旧会话发起交接被拒绝，不再全目录放行。
- 自动化验证：
  - `shared`：`isHandoffMessage`/`isHandoffItem` 正反例；schema 对「bot audience 但 role=user / 缺 author / 非 complete / 有 parts」拒绝；折叠出的交接消息与写入形状一致。
  - `core/team`：`handoff-self`、`handoff-task-invalid` 等错误码稳定。
  - `core/transcript`：原子 `recordHandoff` 成功一次写全、失败不留半写；源消息不是活动消息时拒绝写入。
  - `core/session`：失败/中止不写交接；交接后 steer 不留空消息；取消整条链；崩溃恢复不重放交接。
  - `ui`：作者标签、交接折叠、单 Bot 隐藏、其他 Bot 工具/推理不泄露。
- 需要的实机验证：
  - Windows 11 下同会话从 Bot A 交接给 Bot B，检查消息顺序、当前 Bot、取消与恢复；单 Bot 会话无多余标识。

## 风险

- 原子 `recordHandoff` 需要改动 store 端口与实现；若 SQLite 与内存实现不同步，会出现「内存过、磁盘不过」。移植时同一不变量两边共用一个测试套件。
- ACL 改为 fail-closed 会让缺 `participantAgentIds` 的历史会话无法交接；这是有意的（宁可拒绝也不越权），需在迁移或创建时补齐参与者。
- `Turn 启动时解析接待 Bot` 改变排队语义；若实现时在 scheduler 里读 store，会破坏「scheduler 只写 Turn 边界」的分层，必须经窄端口注入。
- 模型 `result` 与工具循环的组合依赖 AI SDK 行为；实现前需最小样例验证，失败时回退为 run 收尾 `generateObject`，不得生成第二条用户可见回复。
- 本 Note 只写方案与分层契约，不改变当前行为；P0 之前不得声称生产已支持多 Bot 交接（当前 host 不注册多成员 team、无生产 `result`、UI 无投影）。
