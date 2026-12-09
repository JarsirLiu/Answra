# Note：CLI 空闲会话常驻上限与 LRU 回收

状态：提案

## 问题

Phase 1–3a 之后，CLI 可以在同一进程内并行多个会话：每个会话持有一份 `CodingSession`（含最近 snapshot）、一个 `SessionRunQueue`，并在 agent 宿主里对应一个 `TurnScheduler` 与消息投影。删除路径已经能正确释放（见 [CLI 删除会话后释放宿主运行时](../../implemented/bug-fix/2026-12-09-cli-delete-session-releases-runtime.md)），但**常驻数量没有上限**：只要用户不主动删除，每个打开过的会话会一直留在 `TuiRunController.runtimes` 与宿主内存里，直到进程退出。

实际影响：

- `CodingSession.snapshot` 持有整份 transcript（文本、工具输出、图片引用名），coding 会话很容易到几百 KB 到数 MB。
- 宿主侧 `TurnScheduler.turns` 的 `input` 还保留用户消息正文，直到会话被释放。
- 连续开 10–20 个会话后，内存随历史线性增长，而这些会话大概率已经空闲。

产品上不需要同时「活着」这么多会话：用户真正来回切换的通常只有几个。缺的是一条明确的常驻策略，而不是更多持久化或更长的历史。

## 涉及范围

- 代码/模块：
  - `apps/cli/src/session/codingSession.ts`：宿主端口新增可选 `releaseSession`；会话新增 `busy` / `canRelease` / `release()`。
  - `apps/cli/src/adapters/agentCodingHost.ts`：把 `releaseSession` 接到已有的 `CodingApplication.releaseConversation`。
  - `apps/cli/src/tui/runController.ts`：`maxResidentSessions` 选项、每会话 `lastUsedAt`、模型记忆与 `evictForCapacity()`。
  - `apps/cli/src/tui/app/viewStore.ts`：抽出单个 presence 投影，新增只读 `sessionPresence(id)` 供容量判定。
  - `apps/cli/src/tui/targets/localTarget.ts`：定义 `RESIDENT_SESSION_LIMIT = 8` 并注入控制器。
  - `apps/cli/src/tui/targets/remoteTarget.ts`：不改；不注入上限，因此不回收。
- 测试：`apps/cli/test/tui/runController.test.ts`、`apps/cli/test/session/codingSession.test.ts`、`apps/cli/test/tui/app/viewStore.test.ts`。
- 表面：只影响 CLI TUI 的会话常驻与 `/sessions` 展示；不改 Agent 事件、`SessionFrame`、远程协议、SQLite schema 与桌面端，也不新增持久化字段。
- 相关 Note：[CLI TUI 多会话并行与后台会话可见性](2026-12-08-cli-multi-session-parallel.md)、[CLI 删除会话后释放宿主运行时](../../implemented/bug-fix/2026-12-09-cli-delete-session-releases-runtime.md)。

## 提案

### 形态：软上限 + 按需回收

- 常驻上限 `RESIDENT_SESSION_LIMIT = 8`，**含当前活动会话**；低于 2 没有意义，因为无法在活动会话之外再开一个。
- 「常驻」指同时拥有 `CodingSession` 与宿主运行时的会话。非驻留会话只存在于 SQLite，从 `/sessions` 历史打开时按需重建。
- 只在需要腾位置时回收：不做定时扫描，不做空闲超时。两小时没动的会话可能正是用户要回去的那个，按时间回收会误伤。
- 没有可回收候选时允许短暂超过上限（软上限），不阻塞用户新建或切换会话。

### 常驻不是 API 契约

会话的稳定身份是 `conversationId` 与 SQLite 条目；`CodingSession`、snapshot、`TurnScheduler` 都是可丢弃的运行时。由此得到一组硬约束：

- 任何入口（TUI 命令、未来的 AI 会话工具）都只能按 `conversationId` 操作会话，不得跨调用持有 `CodingSession`，也不得假设它常驻。
- 枚举会话必须走持久化列表（`catalog.list` / `listSessions`）；`controller.sessions()` 只代表当前驻留集合，不能当作「全部会话」。
- 需要运行时才能完成的操作（发消息、切换、读实时 presence）在入口处按需重建；删除与列表不需要重建。
- 回收后重开必须复用该会话的模型配置（见下文），否则同一个 ID 会因是否驻留而换模型。

守住这些约束，常驻策略对上层就是透明的实现细节；任何依赖「这个会话一直热着」的逻辑，都会在回收时失效。

### 触发点

只有一个入口会让常驻数增长：`TuiRunController.createRegisteredSession()`，即 `/new` 与从 `/sessions`、`/resume` 打开非驻留会话。

在该方法里，`next.open()` 之前先 `await evictForCapacity(1)`：按上限腾出 1 个位置再打开新会话。启动时的首个 `register()`、切换到已驻留会话都不需要检查。

### 回收候选

一个会话必须同时满足以下条件才可回收：

| 条件 | 来源 | 原因 |
| --- | --- | --- |
| 非活动会话 | `activeId` | 活动会话永远不回收 |
| `presence.status === "idle"` | `TuiViewStore` presence | 它把 `openTurnId`（异常收口后提升的 Turn）也算 running，比控制器本地 status 更准 |
| `queued === 0` | presence | 不丢失已交给宿主的排队消息 |
| `attention === false` | presence | 用户还没看的完成/失败结果不回收 |
| `!session.busy` | `CodingSession` | 双保险，覆盖本地 `activeTurnId` / `sending` |
| 持久化摘要 `messageCount > 0` | `session.findSession(id)` | 保证回收后仍能在 `/sessions` 历史里找到它 |
| 宿主提供 `releaseSession` | `session.canRelease` | 没有端口就不能回收运行时 |

`findSession` 这一条不是形式主义：`listSessionRows` 只列 `message_count > 0` 的会话（`apps/agent/src/core/transcript/persistence/sqlite/sessionRows.ts`）。回收一个没有任何消息的空会话，等于让标签页从 live 列表和历史上同时消失；虽然不丢数据，但没有可解释性。查询失败时按「不可回收」处理。

### LRU 与时间来源

- 每个 runtime 记录 `lastUsedAt`，在 `register`、切回已驻留会话、`submit`、以及离开活动会话（`activate` / `createNew` 切换前）时刷新。
- 候选按 `lastUsedAt` 升序取最久未用者；时间相同时按 `runtimes` 的插入顺序取第一个，保证行为确定、可测。
- 不给 presence 增加 `lastUsedAt`：它只服务回收决策，UI 不需要。

### 回收动作

```
session.release()   // host.runtime.releaseConversation(id)：取消收口、清令牌、清恢复标记、丢弃调度器与投影
session.close()     // 丢掉 snapshot
runtimes.delete(id)
publishSessions()   // store 本来就会移除未列出的 presence 与 seq 游标
```

- 回收**不是删除**：不调用 `catalog.delete`，不写 store，不产生任何持久化副作用。
- `release()` 失败时保留该会话驻留（不 `close()`、不移出 Map），避免半释放状态；继续尝试下一个候选。
- store 侧不需要新接口：`setSessionRuntimes` 已经会丢弃未列出的 record 并清理 `presenceSeq`。

### 每会话模型记忆

被回收的会话重开时，`createRegisteredSession` 原本使用当前活动会话的 `modelConfig`，会导致模型漂移，而回收前它一直用自己那份配置。

- 控制器维护 `Map<conversationId, ConversationModelConfig>`：回收时写入该会话当时的 `session.modelConfig`，`register` 时也写入一次。
- `createRegisteredSession(id)` 优先用记忆值，只对从未在本进程驻留过的历史会话回退到活动会话模型（与现状一致）。
- 删除会话、`closeAll()` 时清理对应条目。

### 远程目标

- `remoteTarget` 不注入上限，控制器因此不回收任何会话；远程协议不需要新增「释放运行时」命令。
- 远程 host 侧的常驻由其自身进程负责，超出本提案范围。

## 影响表面

- 打开超过 8 个**有内容**的会话后，最久未用的空闲会话会从 live 列表消失，但仍可在 `/sessions` 历史中找到并恢复；恢复后 transcript 与回收前一致。
- 运行中、有排队、有未查看完成/失败的会话永不被回收，因此不会悄悄杀掉后台任务。
- 没有可回收候选时允许短暂超过上限，用户不会因为容量策略被拒绝操作。
- 远程目标行为完全不变。
- 被回收会话的时间列从 live 状态退回摘要的 `updatedAt`。

## 曾考虑的替代方案

- **定时或空闲超时回收：** 舍弃。会按「多久没用」误伤用户正要回去的会话，且与 Codex / OpenCode 的现有行为不一致；容量压力 + LRU 更可预测。
- **用 `deleteConversation` 代替释放：** 舍弃。那是删除持久化数据，与「腾内存」不是一回事，且会绕过用户对删除的预期。
- **远程目标一起回收：** 舍弃。远程协议没有释放命令，加命令要改 wire 与 host 能力协商，收益只在 host 侧；本提案不扩协议。
- **只靠 GC / 不设上限：** 舍弃。`CodingSession` 被 `runtimes` 强引用，GC 永远不会回收；宿主 scheduler 同样被持有。
- **回收空会话（`messageCount === 0`）：** 舍弃。历史列表本身就过滤空会话，回收等于让标签页凭空消失；空会话成本很低，保留更可解释。
- **把上限做成配置项或环境变量：** 本期舍弃。没有真实需求，且会新增一条需要长期维护的配置表面；先固化常量，等出现真实诉求再按配置流程引入。

## 验收标准

- 可观察：连续打开超过上限的会话后，最久未用的空闲会话转为历史行；`/sessions` 中 Enter 可恢复，内容不变。
- 自动化：
  - `runController.test.ts`：超限回收 LRU；不回收活动、运行中、有排队、有 attention 的会话；无候选时软超限；重开使用记忆的模型；未配置上限（远程）永不回收。
  - `codingSession.test.ts`：`release()` 转发到宿主端口；`busy` 时拒绝；宿主无端口时显式报错。
  - `viewStore.test.ts`：`sessionPresence(id)` 的 running 派生（含 `openTurnId`）与 attention 读取。
- 契约：回收前后 `conversationId` 与持久化条目不变；对已回收会话执行 `activate` 能恢复内容并沿用原模型；展示与未来的会话工具都不得把 `controller.sessions()` 当作会话全集。
- 命令：`pnpm --filter @answra/cli test`、`pnpm notes:check`、`pnpm verify`。
- 实机：Windows Terminal 与 VS Code 集成终端各开 10 个有消息的会话，确认回收对象是最久未用者、历史可恢复、后台运行会话不受影响。

## 风险

- **软上限**：极端情况下（所有会话都在跑或有 attention）常驻数会超过 8；这是有意的取舍，比拒绝用户操作更安全。
- **历史分页**：被回收的会话若不在 `/sessions` 首屏，需要翻页才能看到；面板已支持分页追加，不新增交互。
- **`/clear` 后的会话**：`messageCount` 归零后不可回收，会一直占位到删除；成本是一个空投影，先接受。
- **模型记忆范围**：只覆盖本进程内被回收过的会话；从未驻留过的旧会话仍按当前活动模型打开，与现状一致。
- **回收与恢复竞态**：只在空闲且无排队时回收；若候选在检查后变为运行（当前 UI 结构下后台会话无法接收新输入），`release()` 会中止该 Turn，属于可接受的防御性行为。
- **并发操作**：未来的 AI 会话工具会与用户命令并发创建、删除与发送。驻留变更（创建、回收、删除）与「确保驻留 + 入队」必须串行化，否则可能回收掉刚重建、尚未入队的会话；3b 落地时即使只有 TUI 调用，也应把入口收成单飞，而不是依赖「当前恰好没有并发」。
- **attention 归属**：后台 `turn-end` 置 attention 是为了保护用户未读结果。若未来由 AI 消费结果、不经过用户查看，该会话会永远不可回收；届时需要按来源区分「用户未读」与「AI 已接管」，不能直接复用同一个标记。
- **自锁与自删**：AI 在会话 A 的 Turn 内操作会话时，向 A 发消息应视为 steer 而不等待新 Turn，删除 A 必须拒绝。该约束属于会话操作入口，不改变本文的回收候选规则。
- **空会话**：AI 只创建不发送时 `messageCount` 为 0，不会被回收；未来工具应把「创建 + 首条消息」设计成一个操作，或对 Agent 创建的空会话单独放宽。
- **作用域**：本文只覆盖用户可见会话。若未来引入 Agent 自有子会话，应使用独立的不可见池与容量策略，不混入 `/sessions` 与本文的 LRU。
