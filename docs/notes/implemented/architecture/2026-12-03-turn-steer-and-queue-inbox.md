# Note：Turn 内 steer 与 Turn 边界 queue 的输入收件箱

状态：已实施

## 问题

用户在一轮 Turn 运行期间继续发消息时，需要区分两种完全不同的投递语义：

1. **steer（Turn 内插入）**：消息属于当前活动 Turn，在下一个 step（下一次模型调用）前插入上下文，模型立即看到；Turn 不结束、不重开。
2. **queue（Turn 边界排队）**：消息不属于当前 Turn，等当前 Turn 完整收口后，再作为新的 Turn 启动。

两者不是一个级别的概念：steer 的宿主是 Turn 内的 step 循环，queue 的宿主是 Turn 调度器。旧实现把两者混成“Turn 级排队”，用户在运行中发的消息要等整轮结束才生效；同时提交时就写 `user` 条目，使排队消息在真正投递前出现在 transcript 里，取消后还留下痕迹。本 Note 用独立收件箱同时修正这两个问题。

## 涉及范围

- 共享契约：`packages/shared/src/schema/session/inbox.ts`、`packages/shared/src/schema/session/index.ts`、`packages/shared/src/channels/conversation.ts`、`packages/shared/src/schema/remote/results.ts`
- Agent 运行时：`apps/agent/src/core/session/inbox.ts`、`inboxStore.ts`、`scheduler.ts`、`turnExecutor.ts`、`itemRecorder.ts`、`contracts.ts`、`sessionRuntime.ts`
- 持久化：`apps/agent/src/core/transcript/memoryInboxStore.ts`、`persistence/sqlite/schema.ts`、`sqliteInboxStore.ts`、`sqliteConversationStore.ts`、migration
- 应用层：`apps/agent/src/coding/application.ts`、`conversation/application.ts`、`answer/application.ts`、`interview/application.ts`、`coding/host.ts`、`host.ts`
- 跨端投影：`apps/cli/src/tui/sessionRunQueue.ts`、`runController.ts`、`apps/cli/src/remote/controller/remoteCodingSessionHost.ts`、`apps/desktop/src/main/conversation/workerTransport.ts`、`packages/ui/src/app/useConversationChat.ts`
- 测试：`apps/agent/test/core/transcript/inboxStore.test.ts`、`apps/agent/test/core/session/*`、`apps/agent/test/coding/application.test.ts`、`apps/agent/test/conversation/*`、`apps/cli/test/tui/*`、`apps/cli/test/remote/*`
- 相关 Note：
  - `docs/notes/implemented/architecture/2026-11-21-agent-step-boundary-queue.md`（旧的 step 边界让位，被本 Note 取代）
  - `docs/notes/proposed/architecture/2026-11-21-turn-boundary-queue-and-handoff.md`（Turn 边界与 handoff 部分保留，本 Note 补充 steer）
  - `docs/notes/implemented/architecture/2026-11-17-sqlite-transcript-store.md`

## 决定

### 1. 一个收件箱，两种投递

所有“已接纳、未投递”的用户输入进入独立 `session_inbox`，带 `delivery: "steer" | "queue"`。收件箱是 pending-only：投递完成即删行，取消即删行。它不写 transcript、不创建 Turn，也不是消息历史；`seq` 在会话内按接纳顺序分配，与 `session_items.next_seq` 完全独立。

`session_inbox` 用表约束锁定语义：`steer` 必须有 `turn_id`，`queue` 必须没有 `turn_id`；`(conversation_id, input_id)` 唯一，避免同一条输入重复接纳。

### 2. 投递是两阶段：先落账，后确认删除

消费方先读取 pending（`listSteers` / `peekQueue`），把 `user` 条目写入 transcript，再用 `complete` 删除收件箱行。顺序不能反过来：

- 如果先删行再写 transcript，写条目失败或进程在两步之间崩溃会永久丢掉用户消息，且 `enqueue` 已经返回成功。
- 两阶段投递失败时 pending 仍在，恢复可以重新投递；已经写入条目的行在恢复时通过 `item_id` 是否存在于 `session_items` 判断“投递已完成”，直接删除而不重复投递。

因此收件箱的保证是“已接纳且未确认的输入不丢”，不是“任何时刻崩溃都不重复”；重复投递由 durable 条目存在性阻断。

### 3. steer 由 TurnExecutor 消费

- 有活动 Turn 时提交 `delivery=steer`：写 inbox，`turn_id = 当前活动 Turn`，返回 `status: "steered"`，不创建新 Turn。
- `SessionTurnExecutor` 在每个 step 开始前读取该 `turnId` 的全部 steer，按接纳顺序写真正的 `user` 条目，`turnId` 仍是当前 Turn，然后进入下一次模型调用。
- `buildCodingMessages` 等上下文构建直接读 transcript 历史，投递后的 user 条目自动进入下一步模型请求；所有 Chat/Coding Bot 都 `includeHistory: true`，不需要在 `StepStart` 再复制一份 steer 正文。
- 首个 step 前到达的 steer 插到空的 assistant 占位之前；已有 step 产出后到达的 steer，在投递时先收口旧 assistant 消息，再为后续 step 开新的 assistant 消息。模型上下文顺序始终是“旧回复 → 用户插入 → 新回复”，不会把一条 assistant 消息跨到用户插入之后。

### 4. queue 由 TurnScheduler 消费

- 有活动 Turn 时提交 `delivery=queue`：写 inbox，`turn_id = NULL`，返回 `status: "queued"`，不创建新 Turn。
- 当前 Turn 收口且调度器空闲时，先读取队首 queue 行，创建新 Turn；新 Turn 从 `recordUserMessage` 起把该输入写成 `user` 条目，确认写入后才删除 pending。
- Turn 正常收口时仍未消费的 steer 自动降级为 queue，下一 Turn 继续处理，不丢消息。
- 收件箱 queue 在调度顺序上先于旧的内存 `queue`；旧队列只服务未传 `delivery` 的既有调用方与恢复场景。

### 5. 取消与退出

- 取消活动 Turn：标记 `cancelRequested`，删除该会话全部 pending（该 Turn 的 steer 与其他 queue），transcript 不留痕；已经投递进 transcript 的 steer 属于该 Turn 的历史，保留。
- 取消单条 pending：只删除那一行，不写 `user` 条目、不写 `turn-end`，transcript 无痕。
- 取消尚未启动的 inbox queue：用 `inputId` 作为 Turn 定位，删除行并让等待方收到 `aborted` 终态；等待它启动的调用方收到“没有 assistant 消息”的显式失败，不会永久挂起。
- 正常退出（`Scheduler.dispose`）清空收件箱 pending，避免退出后又偷偷开始新一轮；崩溃恢复才降级续跑。

### 6. 崩溃恢复

- `session_inbox` 持久化，重启后仍在。
- 恢复时先核对 durable 条目：`item_id` 已存在的 pending 说明投递已完成，只删除收件箱行；未投递的 steer 降级为 queue，queue 行由宿主注入的运行时补齐，下一轮启动，不丢用户消息。
- 恢复顺序固定为：收口半截 Turn → 重建 transcript 视图 → 降级/续跑收件箱；不能提前启动 queue，否则 user 条目会被写进尚未重建的视图。
- 恢复前需要访问令牌的判断使用 `pendingInputCount`，不依赖 Scheduler 是否已创建；否则崩溃遗留的 steer 会在无令牌时被烧成失败回复。

### 7. 结果契约与跨端投影

- `TurnSubmissionResult` 增加 `status: "started" | "queued" | "steered"`，`messageId` 在 `steered` 时缺省；`ConversationSendResult` 增加 `{ status: "steered"; turnId; position: 0 }`，remote 结果 schema 同步。
- CLI TUI 收到 `steered` 时移除本地 prompt、不新建本地 run，并提示“已插入当前回合，下一步生效”；原 Turn 的等待者继续负责收口。远端 controller 收到 `steered` 直接使用当前 `turnId`，不等待 queue start。
- `pending` 在投递前不参与任何消息投影；UI 只消费 `started | steered | queued` 结果，不自行推断消息何时可见。

### 8. 本阶段启用范围

本阶段只启用 CLI coding 的 steer（含 CLI 远程 host）。桌面 conversation 与语音面试涉及打断、TTS 与语音回合语义，`ConversationApplication` / `InterviewApplication` 不传 `delivery`，保持旧的 Turn 级排队行为。queue 保留运行时能力，但不加入口；CLI 运行中所有消息一律走 steer。

这个范围是刻意收窄的：desktop 的停止按钮、语音采集与自动回复都依赖“一轮问答一个可取消单元”，在未评估 steer 对打断和朗读的影响前，不能把 `delivery` 默认成全局行为。

## 模块边界

- `core/session/inbox.ts` 只负责接纳顺序、`delivery` 分流与消息转换；不读写存储、不写 transcript、不创建 Turn。
- `core/session/inboxStore.ts` 只定义持久化端口；内存与 SQLite 实现分别放在 `core/transcript/` 与 `persistence/sqlite/`。
- `TurnExecutor` 只消费 steer，不读取 queue、不判断调度；assistant 消息轮换也只在“本 step 前确实取到 steer”时发生。
- `Scheduler` 只消费 queue 并管理 Turn 顺序，不消费 steer、不写模型上下文；恢复时读取条目只用于判断投递是否已完成。
- `SessionItemRecorder` 仍是条目写入的唯一漏斗；steer 的 user 条目、旧 assistant 收口与新 assistant 占位都经它写入。
- 领域 application 只把宿主的 `delivery` 原样传给运行时，不实现第二种排队；未声明 `delivery` 的调用方保持旧语义。
- UI/worker/remote 只消费 `started | steered | queued` 结果，不自行推断消息何时可见，也不把 pending 混进 transcript。

## 曾考虑的替代方案

- **只用 append-only 的 `pending-user` 条目。** pending 会混进消息历史流，投递要追加第二条 `user` 条目，取消需要写抵消条目或依赖 `turn-end`，fold 投影必须一直过滤。舍弃：pending 不是历史，取消无痕很难在 append-only 里表达。
- **把 steer 塞进 Turn 队列。** steer 会变成新 Turn，等当前 Turn 结束才生效，正是本次要修复的错误。舍弃。
- **只在模型 messages 里插入、不写 transcript。** 用户看不到已发送内容，下一轮历史也无法解释模型为什么提前看到。舍弃。
- **用 `shouldYield` 在 step 边界结束当前 run。** 会让一轮问答被拆成多个 Turn，且无法在同一 Turn 内交错 user/assistant；这正是被本 Note 取代的旧行为。舍弃。
- **取件即删除的单阶段投递。** 实现简单，但在删除 pending 与写入条目之间崩溃会永久丢消息，且无法向用户解释。舍弃，改为“读 → 落账 → 确认删除”，恢复用 durable 条目存在性去重。
- **在收件箱里保留 `queued-user` 条目，与 append-only 消息共存。** 两套 pending 事实，恢复和投影会出现双源。舍弃，二选一。

## 后果与防回退

- steer 会让 transcript 出现 assistant 与 user 交错；投影、压缩、分页与 UI 必须按 `seq` 顺序处理，不能假设“一个 Turn 一条 assistant 消息之后才是一条 user”。
- 同一 Turn 现在可能有多条 assistant 消息；`assistantMessageIds`、等待方与 TUI 折叠都不能只取首条就假定它是唯一回复。
- pending 在投递前不得出现在 transcript，也不得参与压缩摘要；刷新快照时只能从 `session_items` 重建，不能把收件箱行折进消息。
- `TurnSubmission.delivery` 缺省时必须保留旧的“直接创建/排队 Turn”语义；不要把它默认成 `steer`，否则桌面与语音领域会被一并改变。
- 正常退出与崩溃恢复是相反策略：`dispose` 清空 pending，`resume` 才降级续跑。不要把 `dispose` 改成恢复，否则退出后会偷偷启动新 Turn。
- Turn 收口时必须把剩余 steer 降级为 queue，不能在 `finishTurn` 后直接丢弃；取消活动 Turn 时才允许整体删除。
- 只有 `CodingApplication` 显式传 `delivery: "steer"`；新增客户端要启用 steer 必须先评估打断、取消与朗读语义，不能只改一行传参。
- queue 的收件箱路径优先于旧内存队列；这是当前实现顺序，不是永久产品规则。真正开放 queue 入口前要统一两条队列的排序与等待语义。
- `session_inbox.seq` 独立于 `session_items.next_seq`；不要把两者合并，也不要用全局 `SCHEMA_VERSION` 或删库方式升级；`session_inbox` 迁移必须 append-only。
- 投递两阶段的顺序不可交换：先取件再落账会丢消息；`complete` 必须只在条目写入成功后调用。
- 恢复去重依据是 `user` 条目的 `item_id` 与 `inputId` 相同；不要改成按文本或时间比较。

## 验证

- `apps/agent/test/core/transcript/inboxStore.test.ts`：内存与 SQLite 两套实现逐条一致，覆盖 `seq` 连续分配、按 Turn 读取 steer、peek queue、确认删除、取消、Turn 收口降级、恢复降级、会话不存在时 fail-closed。
- `apps/agent/test/core/session/turnExecutor.test.ts`：首个 step 前投递 steer 不轮换 assistant；step 中途到达的 steer 在下一步前投递并轮换 assistant；写 transcript 失败时 pending 保留；最大 step、abort、handoff 场景不回归。
- `apps/agent/test/core/session/scheduler.test.ts`：活动 Turn 中 steer 不创建新 Turn；空闲时 steer 当普通 Turn 启动；queue 在收口后启动；未消费 steer 降级 queue；取消活动 Turn 丢弃全部 pending；按 message id 取消 inbox queue；恢复时已投递 steer 不重复启动、未投递 steer 降级续跑。
- `apps/agent/test/coding/application.test.ts`：真实 HTTP 假模型下，第二条消息返回 `steered`，同一 Turn 的第二步请求包含新消息，transcript 顺序为 user/assistant/user/assistant；取消活动 Turn 后未投递 steer 不出现；shutdown 清空 pending。
- `apps/cli/test/tui/*` 与 `apps/cli/test/remote/*`：TUI 收到 `steered` 不新建本地 run、不覆盖活动 phase；remote 收到 `steered` 直接使用当前 `turnId`，不等待 queue start。
- `apps/agent/test/conversation/*`：未传 `delivery` 的团队消息与 handoff 行为不变，只做 `status` 类型收窄。
- 命令结果：`pnpm --filter @answra/agent test` 通过 1023 个测试（130 个文件）；`pnpm --filter @answra/cli test` 通过 553 个测试（80 个文件）；`pnpm db:check`、`pnpm notes:check`、`pnpm verify` 通过。
- 需要的实机验证：CLI TUI 连续发送，确认 steer 在当前 Turn 内生效、取消后无残留；重启后确认已投递 steer 不重复、未投递 steer 续跑。
