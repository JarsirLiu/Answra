# Note：CLI 空闲会话常驻上限与 LRU 回收

状态：已实施

## 问题

Phase 1–3a 之后，CLI 可以在同一进程内并行多个会话：每个会话持有一份 `CodingSession`（含最近 snapshot）、一个 `SessionRunQueue`，并在 agent 宿主里对应一个 `TurnScheduler` 与消息投影。删除路径已经能正确释放（见 [CLI 删除会话后释放宿主运行时](../bug-fix/2026-12-09-cli-delete-session-releases-runtime.md)），但**常驻数量没有上限**：只要用户不主动删除，每个打开过的会话会一直留在 `TuiRunController.runtimes` 与宿主内存里，直到进程退出。

实际影响：

- `CodingSession.snapshot` 持有整份 transcript（文本、工具输出、图片引用名），coding 会话很容易到几百 KB 到数 MB。
- 宿主侧 `TurnScheduler.turns` 的 `input` 还保留用户消息正文，直到会话被释放。
- 连续开 10–20 个会话后，内存随历史线性增长，而这些会话大概率已经空闲。

产品上不需要同时「活着」这么多会话：用户真正来回切换的通常只有几个。缺的是一条明确的常驻策略，而不是更多持久化或更长的历史。

## 涉及范围

- 代码/模块：
  - `apps/cli/src/tui/residentSessions.ts`：容量策略单元。`isReclaimable` 判定单个会话，`ResidentSessions` 记录使用顺序与模型记忆并给出回收名单；不持有会话、store 或宿主。
  - `apps/cli/src/session/codingSession.ts`：宿主端口新增可选 `releaseSession`；会话新增 `busy` / `canRelease` / `release()`，原有空闲判断统一走 `busy`。
  - `apps/cli/src/adapters/agentCodingHost.ts`：把 `releaseSession` 接到已有的 `CodingApplication.releaseConversation`。
  - `apps/cli/src/tui/runController.ts`：`maxResidentSessions` 选项、驻留变更单飞队列、`reclaimForCapacity()`、回收动作与模型记忆。
  - `apps/cli/src/tui/app/viewStore.ts`：抽出单个 presence 投影，新增只读 `sessionPresence(id)`。
  - `apps/cli/src/tui/targets/localTarget.ts`：定义 `RESIDENT_SESSION_LIMIT = 8` 并注入控制器。
  - `apps/cli/src/tui/targets/remoteTarget.ts`：不改；不注入上限，因此不回收。
- 测试：`apps/cli/test/tui/residentSessions.test.ts`、`apps/cli/test/tui/runController.test.ts`、`apps/cli/test/session/codingSession.test.ts`、`apps/cli/test/tui/app/viewStore.test.ts`。
- 表面：只影响 CLI TUI 的会话常驻与 `/sessions` 展示；不改 Agent 事件、`SessionFrame`、远程协议、SQLite schema 与桌面端，也不新增持久化字段。
- 相关 Note：[CLI TUI 多会话并行与后台会话可见性](../../proposed/feature/2026-12-08-cli-multi-session-parallel.md)、[CLI 删除会话后释放宿主运行时](../bug-fix/2026-12-09-cli-delete-session-releases-runtime.md)。

## 决定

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

### 触发点与串行化

只有两个入口会让驻留集合变化：`createRegisteredSession()`（`/new`、从 `/sessions` / `/resume` 打开非驻留会话）与 `delete()`。二者都经 `inResidencyOrder()` 排队，同一个 Promise 链保证创建、回收与删除不交叉执行。

- 创建时先 `await reclaimForCapacity(current)`，再 `open()` 新会话。
- 启动时的首个 `register()`、切换到已驻留会话都不需要容量检查。
- 串行化的目的不是当前 UI 会并发，而是让未来按 ID 操作会话的入口可以安全复用同一套驻留变更。

### 回收候选

一个会话必须同时满足以下条件才可回收：

| 条件 | 来源 | 原因 |
| --- | --- | --- |
| 非活动会话 | `activeId` | 活动会话永远不回收 |
| `presence.status === "idle"` | `TuiViewStore.sessionPresence` | 它把 `openTurnId`（异常收口后提升的 Turn）也算 running，比控制器本地 status 更准 |
| `queued === 0` | presence | 不丢失已交给宿主的排队消息 |
| `attention === false` | presence | 用户还没看的完成/失败结果不回收 |
| `!session.busy` | `CodingSession` | 双保险，覆盖本地 `activeTurnId` / `sending` / 压缩 |
| 持久化摘要 `messageCount > 0` | `session.findSession(id)` | 保证回收后仍能在 `/sessions` 历史里找到它 |
| 宿主提供 `releaseSession` | `session.canRelease` | 没有端口就不能回收运行时 |

`findSession` 这一条不是形式主义：`listSessionRows` 只列 `message_count > 0` 的会话（`apps/agent/src/core/transcript/persistence/sqlite/sessionRows.ts`）。回收一个没有任何消息的空会话，等于让标签页从 live 列表和历史上同时消失；虽然不丢数据，但没有可解释性。

摘要查询用 `Promise.allSettled` 并发执行，失败或缺失按「没有历史」处理：结果只能是**不回收**（软超限），不会误杀。

### LRU 与时间来源

- 每个会话记录一个单调递增的使用序号，在 `register`、切回已驻留会话、`submit`、以及离开活动会话时刷新。
- 候选按使用序号升序取最久未用者；没有并列，行为确定、可测。
- 没有采用墙钟 `lastUsedAt`：LRU 只需要相对顺序，序号天然唯一且不依赖测试时钟。
- 不给 presence 增加使用时间：它只服务回收决策，UI 不需要。

### 回收动作

```
session.release()   // host.runtime.releaseConversation(id)：取消收口、清令牌、清恢复标记、丢弃调度器与投影
session.close()     // 丢掉 snapshot
runtimes.delete(id)
publishSessions()   // store 本来就会移除未列出的 presence 与 seq 游标
```

- 回收**不是删除**：不调用 `catalog.delete`，不写 store，不产生任何持久化副作用。
- `release()` 失败时保留该会话驻留（不 `close()`、不移出 Map），继续处理名单里的下一个候选；容量在下一次打开时重新评估。
- store 侧不需要新接口：`setSessionRuntimes` 已经会丢弃未列出的 record 并清理 `presenceSeq`。

### 每会话模型记忆

被回收的会话重开时，`createRegisteredSession` 原本使用当前活动会话的 `modelConfig`，会导致模型漂移，而回收前它一直用自己那份配置。

- `ResidentSessions` 维护 `Map<conversationId, ConversationModelConfig>`：`register` 时写入，回收前再写入一次（覆盖驻留期间的 `/model` 切换）。
- `createRegisteredSession(id)` 优先用记忆值，只对从未在本进程驻留过的历史会话回退到活动会话模型（与现状一致）。
- 删除会话、`closeAll()` 时清理对应条目。

### 远程目标

- `remoteTarget` 不注入上限，控制器因此不回收任何会话；远程协议不需要新增「释放运行时」命令。
- 远程 host 侧的常驻由其自身进程负责，超出本笔记范围。

## 影响表面

- 打开超过 8 个**有内容**的会话后，最久未用的空闲会话会从 live 列表消失，但仍可在 `/sessions` 历史中找到并恢复；恢复后 transcript 与回收前一致。
- 运行中、有排队、有未查看完成/失败的会话永不被回收，因此不会悄悄杀掉后台任务。
- 没有可回收候选时允许短暂超过上限，用户不会因为容量策略被拒绝操作。
- 远程目标行为完全不变。
- 被回收会话的时间列从 live 状态退回摘要的 `updatedAt`。

## 曾考虑的替代方案

- **定时或空闲超时回收：** 舍弃。会按「多久没用」误伤用户正要回去的会话，且与 Codex / OpenCode 的现有行为不一致；容量压力 + LRU 更可预测。
- **用 `deleteConversation` 代替释放：** 舍弃。那是删除持久化数据，与「腾内存」不是一回事，且会绕过用户对删除的预期。
- **远程目标一起回收：** 舍弃。远程协议没有释放命令，加命令要改 wire 与 host 能力协商，收益只在 host 侧；本期不扩协议。
- **只靠 GC / 不设上限：** 舍弃。`CodingSession` 被 `runtimes` 强引用，GC 永远不会回收；宿主 scheduler 同样被持有。
- **墙钟 `lastUsedAt`：** 舍弃。时间戳会并列、依赖测试时钟，而 LRU 只需要顺序；单调序号更小也更确定。
- **回收空会话（`messageCount === 0`）：** 舍弃。历史列表本身就过滤空会话，回收等于让标签页凭空消失；空会话成本很低，保留更可解释。
- **把上限做成配置项或环境变量：** 本期舍弃。没有真实需求，且会新增一条需要长期维护的配置表面；先固化常量，等出现真实诉求再按配置流程引入。

## 后果与防回退

- 会话身份不变：回收前后 `conversationId` 与持久化条目一致；对已回收会话执行 `activate` 能恢复内容并沿用原模型。
- 回收只发生在「打开新会话」这一条路径上，且必须同时满足空闲、无排队、无未读完成、有历史、可释放；任何一条不满足就保留驻留。
- `release()` 失败不得导致半关闭：`CodingSession.release` 在 `busy`、未打开、无端口时都显式报错且不调用宿主。
- 防回退测试在 `runController.test.ts` 覆盖：LRU 顺序、活动/运行中/无历史/有 attention 不回收、释放失败保留驻留、模型记忆、未配置上限永不回收。
- 远程目标不得因为「顺手对齐」而注入上限；远程回收需要先有协议命令，见上面的替代方案。
- 不要用 `controller.sessions()` 当作会话全集；它是驻留集合，历史枚举走持久化列表。

## 验证

- `pnpm --filter @answra/cli test`：91 个测试文件、721 条用例通过，包含上述新增用例。
- `pnpm --filter @answra/cli typecheck`：通过。
- `pnpm exec biome check`（改动文件）：通过。
- `pnpm notes:check`：通过。
- 实机验收（待执行）：Windows Terminal 与 VS Code 集成终端各开 10 个有消息的会话，确认回收对象是最久未用者、历史可恢复、后台运行会话不受影响。
