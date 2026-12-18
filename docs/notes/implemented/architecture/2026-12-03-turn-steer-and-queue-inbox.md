# Note：Turn 内 steer 与 Turn 边界 queue 的输入收件箱

状态：已实施

## 问题

用户在一轮 Turn 运行期间继续发消息时，需要区分两种完全不同的投递语义：

1. **steer（Turn 内插入）**：消息属于当前活动 Turn，在下一个 step（下一次模型调用）前插入上下文，模型立即看到；Turn 不结束、不重开。
2. **queue（Turn 边界排队）**：消息不属于当前 Turn，等当前 Turn 完整收口后，再作为新的 Turn 启动。

两者不是一个级别的概念：steer 的宿主是 Turn 内的 step 循环，queue 的宿主是 Turn 调度器。旧实现把两者混成“Turn 级排队”，用户在运行中发的消息要等整轮结束才生效；同时提交时就写 `user` 条目，使排队消息在真正投递前出现在 transcript 里，取消后还留下痕迹。本 Note 用独立收件箱同时修正这两个问题。

## 涉及范围

- 共享契约：`packages/shared/src/schema/session/inbox.ts`、`packages/shared/src/schema/session/index.ts`、`packages/shared/src/channels/conversation.ts`、`packages/shared/src/schema/remote/results.ts`
- Agent 运行时：`apps/agent/src/core/session/inbox.ts`、`inboxStore.ts`、`memoryInboxStore.ts`、`turnInbox.ts`、`scheduler.ts`、`turnExecutor.ts`、`itemRecorder.ts`、`contracts.ts`、`sessionRuntime.ts`
- 持久化：`apps/agent/src/core/transcript/persistence/sqlite/schema.ts`、`sqliteInboxStore.ts`、`sqliteConversationStore.ts`、migration
- 应用层：`apps/agent/src/coding/application.ts`、`conversation/application.ts`、`answer/application.ts`、`interview/application.ts`、`coding/host.ts`、`host.ts`
- 跨端投影：`apps/cli/src/tui/sessionRunQueue.ts`、`runController.ts`、`app/App.tsx`、`apps/cli/src/remote/controller/remoteCodingSessionHost.ts`、`apps/desktop/src/main/conversation/workerTransport.ts`、`packages/ui/src/app/useConversationChat.ts`
- 测试：`apps/agent/test/core/transcript/inboxStore.test.ts`、`apps/agent/test/core/session/*`、`apps/agent/test/coding/application.test.ts`、`apps/agent/test/conversation/*`、`apps/cli/test/tui/*`、`apps/cli/test/remote/*`
- 相关 Note：
  - `docs/notes/implemented/architecture/2026-11-21-agent-step-boundary-queue.md`（旧的 step 边界让位，被本 Note 取代）
  - `docs/notes/proposed/architecture/2026-11-21-turn-boundary-queue-and-handoff.md`（Turn 边界与 handoff 部分保留，本 Note 补充 steer）
  - `docs/notes/implemented/architecture/2026-11-17-sqlite-transcript-store.md`
  - `docs/notes/implemented/bug-fix/2026-12-10-cli-steered-prompt-visibility.md`（steered 的本地可见性与收口）

## 决定

### 1. 一个收件箱，两种投递

所有“已接纳、未投递”的用户输入进入独立 `session_inbox`，带 `delivery: "steer" | "queue"`。收件箱是 pending-only：投递完成即删行，取消即删行。它不写 transcript、不创建 Turn，也不是消息历史；`seq` 在会话内按接纳顺序分配，与 `session_items.next_seq` 完全独立。

`session_inbox` 用表约束锁定语义：`steer` 必须有 `turn_id`，`queue` 必须没有 `turn_id`；`(conversation_id, input_id)` 唯一，避免同一条输入重复接纳。

### 2. 投递是两阶段：先落账，后确认删除

消费方先读取 pending（`listSteers` / `peekQueue`），把 `user` 条目写入 transcript，再用 `complete` 删除收件箱行。顺序不能反过来：

- 如果先删行再写 transcript，写条目失败或进程在两步之间崩溃会永久丢掉用户消息，且 `enqueue` 已经返回成功。
- 两阶段投递失败时 pending 仍在，恢复可以重新投递；已经写入条目的行在恢复时通过 `item_id` 是否存在于 `session_items` 判断“投递已完成”，直接删除而不重复投递。

因此收件箱的保证是“已接纳且未确认的输入不丢”，不是“任何时刻崩溃都不重复”；重复投递由 durable 条目存在性阻断。

### 3. steer 由 TurnExecutor 消费，且绝不在 Turn 外改写

- 有活动 Turn 时提交 `delivery=steer`：写 inbox，`turn_id = 当前活动 Turn`，返回 `status: "steered"`，不创建新 Turn。
- `SessionTurnExecutor` 在每个 step 开始前经 `TurnSteerPort.consumeSteers` 读取该 `turnId` 的全部 steer，按接纳顺序写真正的 `user` 条目，`turnId` 仍是当前 Turn，然后进入下一次模型调用。
- `buildCodingMessages` 等上下文构建直接读 transcript 历史，投递后的 user 条目自动进入下一步模型请求；所有 Chat/Coding Bot 都 `includeHistory: true`，不需要在 `StepStart` 再复制一份 steer 正文。
- 首个 step 前到达的 steer 插到空的 assistant 占位之前；已有 step 产出后到达的 steer，在投递时先收口旧 assistant 消息，再为后续 step 开新的 assistant 消息。模型上下文顺序始终是“旧回复 → 用户插入 → 新回复”，不会把一条 assistant 消息跨到用户插入之后。

**Turn 只能带着 steer 一起结束，不能把 steer 甩给下一轮。** 模型给出收尾信号（`stop`）时，执行器在返回终态前必须调用 `TurnSteerPort.trySeal`：

- 收件箱仍有该 Turn 的 steer → 返回 `false`，Turn 继续下一个 step，先把消息投递并让模型看到；
- 没有 steer → 在同一串行点把 Turn 标记为 `sealed` 并返回 `true`，此后到达的插入被拒绝。
- `sealed` 之后的 steer 提交按普通提交创建**新 Turn**（`status: "queued"`），客户端用现有 queue 跟踪；它不会被改写成收件箱 queue 行，也不会伪装成当前 Turn 的一部分。

这条闸门是行为回归的修复点。早期实现选择“Turn 收口时把剩余 steer 降级为 queue”，结果是：客户端收到 `steered` 后以为消息属于当前 Turn，但引擎在收口后立刻启动了一个客户端不知道的新 Turn——TUI 没有 spinner、Esc 取消不了、空闲类命令误放行。现在正常收口必须先把 steer 消费进当前 Turn；只有 Turn 已经结束（异常收口或崩溃恢复）才允许在 idle 边界把残留 steer 提升为下一个 Turn。TUI 同时以 snapshot 的 `activeTurnId` 作为运行事实，异常提升出来的 Turn 仍有 spinner，Esc 也能取消。

### 4. queue 由 TurnScheduler 消费

- 有活动 Turn 时提交 `delivery=queue`：写 inbox，`turn_id = NULL`，返回 `status: "queued"`，不创建 Turn。
- 当前 Turn 收口且调度器空闲时，先读取队首 queue 行，创建新 Turn；新 Turn 从 `recordUserMessage` 起把该输入写成 `user` 条目，确认写入后才删除 pending。
- 收件箱 queue 在调度顺序上先于旧的内存 `queue`；旧队列只服务未传 `delivery` 的既有调用方与恢复场景。
- queue 入口本阶段不开放；**正常收口不得把 steer 改写成 queue 投递**。Turn 已经结束（异常收口或崩溃恢复）时残留 steer 会在 idle 边界提升为下一个 Turn，这是归属重挂，不是把已返回 `steered` 的输入悄悄降级。

### 5. 取消与退出

- 取消活动 Turn：标记 `cancelRequested`，删除该会话全部 pending（该 Turn 的 steer 与其他 queue），transcript 不留痕；已经投递进 transcript 的 steer 属于该 Turn 的历史，保留。
- `consumeSteers` 的“读取 → 写 transcript → 确认删除”与 `admitSteer` / `cancel` / `trySeal` 共用 Scheduler 的串行点。因此取消不会插进投递中间：要么先投递完（消息成为该 Turn 历史），要么先清空收件箱（消息不落 transcript）。
- 取消单条 pending：只删除那一行，不写 `user` 条目、不写 `turn-end`，transcript 无痕。
- 取消尚未启动的 inbox queue：用 `inputId` 作为 Turn 定位，删除行并让等待方收到 `aborted` 终态；等待它启动的调用方收到“没有 assistant 消息”的显式失败，不会永久挂起。
- 正常退出（`Scheduler.dispose`）清空收件箱 pending，避免退出后又偷偷开始新一轮。

### 6. idle 边界提升：崩溃恢复与异常收口

- `session_inbox` 持久化，重启后仍在。
- 恢复时先核对 durable 条目：`item_id` 已存在的 pending 说明投递已完成，只删除收件箱行。
- 未投递的 steer 原 Turn 已经结束，不能再投递进那个 Turn。恢复与异常收口共用 `TurnInbox.promoteSteers`：把 steer 改挂为 `queue` 行（`promoteAsTurn`），补上 runtime/source/agentId 后由 Scheduler 立即启动新 Turn。已接纳的输入绝不遗留给下一次进程启动。
- 正常收口仍由 `trySeal` 闸门保证收件箱没有 steer；只有 Turn 已经结束（step 抛错、写条目失败导致异常收口，或进程崩溃）才进入这条路径。
- 恢复专用语义与运行时的区别只在触发时机：崩溃恢复发生在任何客户端认领之前；异常收口发生在活动 Turn 收口之后，客户端已通过 snapshot 的 `activeTurnId` 跟踪新 Turn，不存在“以为在 Turn 内、实际变成新 Turn”的缺口。
- 恢复顺序固定为：收口半截 Turn → 重建 transcript 视图 → 提升/续跑收件箱；不能提前启动 queue，否则 user 条目会被写进尚未重建的视图。
- 恢复前需要访问令牌的判断使用 `pendingInputCount`，不依赖 Scheduler 是否已创建；否则崩溃遗留的 steer 会在无令牌时被烧成失败回复。

### 7. 结果契约与跨端投影

- `TurnSubmissionResult` 是判别联合：`started` 带 `messageId` 与 `position: 0`；`queued` 只有 `turnId` 与正整数 `position`（assistant 消息尚未分配）；`steered` 带 `messageId`（投递后的 user 条目 id）与 `position: 0`。不再用可选字段表达分支。
- `ConversationSendResult` 增加 `{ status: "steered"; turnId; messageId?; position: 0 }`，remote 结果 schema 同步；`messageId` 对旧版远端 host 可选。
- CLI TUI 收到 `steered` 时保留本地正文气泡（与 transcript 的 user 消息同形，无状态标签、无额外通知），不新建本地 run；待 transcript 出现同一 `messageId` 的 user 条目后移除投影，原 Turn 的等待者继续负责收口。远端 controller 收到 `steered` 直接使用当前 `turnId`，不等待 queue start。
- `sealed` 之后的新提交回到普通 `queued` 路径，TUI 用 `waitForQueueStart` + `wait` 正常跟踪，不会出现无主的运行中 Turn。
- `pending` 在投递前不参与任何消息投影；`steered` 已由 host 接纳，TUI 用返回的 `messageId` 做本地可见投影，并在 user 条目落账后收口，不把 pending 当成 transcript。

### 8. 本阶段启用范围（后续变更）

本阶段只启用 CLI coding 的 steer（含 CLI 远程 host）。桌面 conversation 与语音面试涉及打断、TTS 与语音回合语义，`ConversationApplication` / `InterviewApplication` 不传 `delivery`，保持旧的 Turn 级排队行为；它们也拿不到 `TurnSteerPort`，每个 step 前不会消费收件箱。

这个范围是刻意收窄的：desktop 的停止按钮、语音采集与自动回复都依赖“一轮问答一个可取消单元”，在未评估 steer 对打断和朗读的影响前，不能把 `delivery` 默认成全局行为。

后续变更（2026-12-18）：桌面 conversation 已评估停止/取消与本地可见性后启用 steer（仅普通 chat，team 仍保持旧 Turn 级排队），见 [桌面聊天运行中消息排队与下一步插入](../feature/2026-12-18-desktop-chat-steer-and-queue.md)；`InterviewApplication` 与 `AnswerApplication` 仍不传入 `delivery`，本节其余约束继续有效。

### 9. 步数：不设任何硬上限

- `SessionTurnExecutor` 不持有 `maxSteps` 硬上限，也不因 step 数把 Turn 判为失败。对齐 opencode v2：step 循环本身不设默认上限。
- 2026-12-09 起领域层的工具步额度也已移除：`createToolStepLimit`、`prepareStep` 与 `toolStepIndex` 全部删除，所有模式都不再因工具步数强制收尾。见 [移除所有模式的工具步数上限](../bug-fix/2026-12-09-remove-tool-step-limits.md)。
- `StepStart` 只带 Turn 级 `index`（Turn 内顺序，不重置）；steer 投递后不重置任何步数额度，只轮换 assistant 消息。
- 崩溃或异常收口不再依赖 step 上限触发；残留 steer 一律走 idle 边界提升。

## 模块边界

- `core/session/inbox.ts` 只做投递语义与消息转换（复用 `createUserMessage`）；不读写存储、不写 transcript、不创建 Turn。
- `core/session/inboxStore.ts` 只定义持久化端口；内存实现 `memoryInboxStore.ts` 与运行时编排 `turnInbox.ts` 都在 `core/session`，只有 SQLite 适配器留在 `persistence/sqlite/`。收件箱不是 transcript 概念，依赖方向保持 `persistence → session`，不允许 `core/transcript → core/session`。
- `TurnInbox` 持有 queue 行的提交上下文，负责接纳、两阶段投递、恢复改挂与丢弃；它不判断 Turn 何时收口，也不创建 Turn。
- `TurnExecutor` 通过 `TurnSteerPort` 消费 steer 并在收口前请求封闭；不直接读写收件箱存储，不判断调度。
- `Scheduler` 决定“何时”接纳/封闭/取消，并消费 queue；不写模型上下文，不复制收件箱规则。
- `SessionItemRecorder` 仍是条目写入的唯一漏斗；steer 的 user 条目、旧 assistant 收口与新 assistant 占位都经它写入。
- 领域 application 只把宿主的 `delivery` 原样传给运行时，不实现第二种排队；未声明 `delivery` 的调用方保持旧语义。

## 曾考虑的替代方案

- **只用 append-only 的 `pending-user` 条目。** pending 会混进消息历史流，投递要追加第二条 `user` 条目，取消需要写抵消条目或依赖 `turn-end`，fold 投影必须一直过滤。舍弃：pending 不是历史，取消无痕很难在 append-only 里表达。
- **把 steer 塞进 Turn 队列。** steer 会变成新 Turn，等当前 Turn 结束才生效，正是本次要修复的错误。舍弃。
- **Turn 收口时把剩余 steer 降级为 queue。** 第一版实现如此，导致 Turn 收口后多出一个客户端不可见的运行中 Turn（无 spinner、不可取消、空闲命令误放行），且 queue 的位置语义被污染。舍弃，改为“收口前必须消费完或继续 step”。
- **只在模型 messages 里插入、不写 transcript。** 用户看不到已发送内容，下一轮历史也无法解释模型为什么提前看到。舍弃。
- **用 `shouldYield` 在 step 边界结束当前 run。** 会让一轮问答被拆成多个 Turn，且无法在同一 Turn 内交错 user/assistant；这正是被本 Note 取代的旧行为。舍弃。
- **取件即删除的单阶段投递。** 实现简单，但在删除 pending 与写入条目之间崩溃会永久丢消息，且无法向用户解释。舍弃，改为“读 → 落账 → 确认删除”，恢复用 durable 条目存在性去重。
- **在收件箱里保留 `queued-user` 条目，与 append-only 消息共存。** 两套 pending 事实，恢复和投影会出现双源。舍弃，二选一。

## 后果与防回退

- steer 会让 transcript 出现 assistant 与 user 交错；投影、压缩、分页与 UI 必须按 `seq` 顺序处理，不能假设“一个 Turn 一条 assistant 消息之后才是一条 user”。
- 同一 Turn 现在可能有多条 assistant 消息；`assistantMessageIds`、等待方与 TUI 折叠都不能只取首条就假定它是唯一回复。
- Turn 可以因为 steer 在模型给出 `stop` 之后继续 step；Turn 本身没有默认硬 step 上限，也没有领域级工具步额度。steer 投递只轮换 assistant 消息，不重置任何步数计数。
- 异常收口（step 抛错、写条目失败）与崩溃遗留的 steer 在 idle 边界提升为下一个 Turn 并立即启动，不能留给下一次进程启动；正常收口仍由收口闸门保证没有 steer。两条路径共用 `promoteSteers`，不要为异常收口另写一套降级逻辑。
- 收口闸门必须与接纳共用串行点：`trySeal` 返回 `true` 之后不得再接受任何 `steer` 插入；否则“检查为空”和“真正收口”之间会留下孤儿 pending。
- `consumeSteers` 不得在串行点之外调用；否则取消可以插在“读到 steer”和“写 user 条目”之间，取消后仍会留下消息。
- pending 在投递前不得出现在 transcript，也不得参与压缩摘要；刷新快照时只能从 `session_items` 重建，不能把收件箱行折进消息。
- `TurnSubmission.delivery` 缺省时必须保留旧的“直接创建/排队 Turn”语义；不要把它默认成 `steer`，否则桌面与语音领域会被一并改变。
- 正常退出与崩溃恢复是相反策略：`dispose` 清空 pending，`resume` 才改挂续跑。不要把 `dispose` 改成恢复，否则退出后会偷偷启动新 Turn。
- `promoteAsTurn` / `promoteSteers` 只允许在 Turn 已经结束（崩溃恢复或异常收口）时调用；正常收口调用它们就是把 steer 降级成 queue，属于明确禁止的行为。
- 只有 `CodingApplication` 显式传 `delivery: "steer"`；新增客户端要启用 steer 必须先评估打断、取消与朗读语义，不能只改一行传参。
- queue 的收件箱路径优先于旧内存队列；这是当前实现顺序，不是永久产品规则。真正开放 queue 入口前要统一两条队列的排序与等待语义。
- `session_inbox.seq` 独立于 `session_items.next_seq`；不要把两者合并，也不要用全局 `SCHEMA_VERSION` 或删库方式升级；`session_inbox` 迁移必须 append-only。
- 投递两阶段的顺序不可交换：先取件再落账会丢消息；`complete` 必须只在条目写入成功后调用。
- 恢复去重依据是 `user` 条目的 `item_id` 与 `inputId` 相同；不要改成按文本或时间比较。
- 删除会话必须显式清理 `session_inbox`，与 `session_items` 一样不依赖连接级 `foreign_keys` 开关。

## 验证

- `apps/agent/test/core/transcript/inboxStore.test.ts`：内存与 SQLite 两套实现逐条一致，覆盖 `seq` 连续分配、按 Turn 读取 steer、peek queue、确认删除、取消、`promoteAsTurn` 改挂、会话不存在时 fail-closed。
- `apps/agent/test/core/session/turnExecutor.test.ts`：首个 step 前投递 steer 不轮换 assistant；step 中途到达的 steer 在下一步前投递并轮换 assistant；**模型已给出 `stop` 后才到达的 steer 仍留在同一 Turn**；写 transcript 失败时 pending 保留；Turn 级 `index` 跨工具步递增、steer 投递后继续递增；abort、handoff 场景不回归。
- `apps/agent/test/core/session/scheduler.test.ts`：活动 Turn 中 steer 不创建新 Turn；空闲时 steer 当普通 Turn 启动；queue 在收口后启动；**有 pending steer 时收口闸门返回 `false`**；**Turn 封闭后的 steer 按新 Turn 排队而不是改写成 queue 行**；**异常收口在 idle 边界把残留 steer 提升为新 Turn 并立即启动、收件箱清空**；取消活动 Turn 丢弃全部 pending；按 message id 取消 inbox queue；恢复时已投递 steer 不重复启动、未投递 steer 改挂为新 Turn。
- `apps/agent/test/coding/application.test.ts`：真实 HTTP 假模型下，第二条消息返回 `steered`，同一 Turn 的第二步请求包含新消息，transcript 顺序为 user/assistant/user/assistant；**最终回答流式期间插入的消息仍由同一 Turn 处理**；取消活动 Turn 后未投递 steer 不出现；shutdown 清空 pending。
- `apps/cli/test/tui/*` 与 `apps/cli/test/remote/*`：TUI 收到 `steered` 不新建本地 run、不覆盖活动 phase，并在 transcript 出现同一 `messageId` 的 user 条目后移除本地投影；`queued` 继续用 `waitForQueueStart` + `wait` 跟踪；**只有 snapshot `activeTurnId` 的 Turn 仍显示 busy，Esc 用该 turnId 取消**；remote 收到 `steered` 直接使用当前 `turnId`，不等待 queue start。
- `apps/agent/test/conversation/*`：未传 `delivery` 的团队消息与 handoff 行为不变，只做 `status` 类型收窄。
- 命令结果：`pnpm --filter @answra/agent test`、`pnpm --filter @answra/cli test`、`pnpm db:check`、`pnpm notes:check`、`pnpm verify` 全部通过。
- 需要的实机验证：CLI TUI 连续发送，确认 steer 在当前 Turn 内生效、取消后无残留；重启后确认已投递 steer 不重复、未投递 steer 续跑。
