# Note：CLI 后台会话 presence 与完成通知

状态：已实施

## 问题

`/new` 已能创建独立 `CodingSession`，旧会话继续在后台执行（见 [CLI `/new` 创建独立会话](./2026-12-09-cli-new-independent-session.md)），但 TUI 仍只表达活动会话：

- `TuiViewStore.applyFrame` 在活动过滤之后才消费 durable 帧，后台会话的 `turn-end` 被直接丢弃。
- `TuiRunController.runtime()` 已把后台 `busy` 计入 `runActive`，所以后台运行时模型配置等命令会被拒绝，界面却仍显示 `idle`；状态与事实不一致。
- 后台完成没有通知，用户必须手动切回才知道结果。
- `remoteTarget.activate` 固定刷新创建目标时的 `session`，`/new` 之后切回远程会显示错会话；两个目标的 `dispose` 只关闭一个会话。

完整设计见 [CLI TUI 多会话并行](../../proposed/feature/2026-12-08-cli-multi-session-parallel.md)。本 Note 只记录 Phase 1 剩余的可见性部分。

## 涉及范围

- 代码/模块：
  - `apps/cli/src/tui/app/sessionPresence.ts`（新增）：presence 词汇、标题派生、帧事实、后台计数。
  - `apps/cli/src/tui/app/viewStore.ts`：`state.sessions` / `state.activeConversationId`、帧 fan-out、通知与 attention。
  - `apps/cli/src/tui/runController.ts`：`sessions()` 全量运行事实、`publishSessions()`、`closeAll()`。
  - `apps/cli/src/tui/chrome/BackgroundSessions.tsx`（新增）与 `app/App.tsx`：后台 pill。
  - `apps/cli/src/tui/targets/localTarget.ts`、`remoteTarget.ts`：目标激活时重建 presence、释放全部会话、远程回到当前会话。
- 测试：`apps/cli/test/tui/app/sessionPresence.test.ts`（新增）、`viewStore.test.ts`、`runController.test.ts`、`chrome/backgroundSessions.test.tsx`（新增）。
- 表面：只改 CLI TUI 与会话编排；不修改 Agent 事件、`SessionFrame`、远程协议、SQLite schema 或桌面端。

## 决定

### 1. 运行事实与完成事实分权

| 事实 | 所有者 |
| --- | --- |
| 会话集合、`busy` / `cancelling` / 排队数 | `TuiRunController` |
| Turn 终态、标题、attention | durable 条目帧 + `TuiViewStore` |

`TuiRunController.sessions()` 返回 `{ conversationId, status, queued }` 全量事实，`sync(runtime)` 每次先 `publishSessions()`，再只对活动会话更新 `phase` / 排队投影。`store.setSessionRuntimes(facts)` 是替换式发布：标题、`outcome`、`attention`、`openTurnId` 保留，未列出的会话连同 `seq` 游标一起删除。

`status` 仍只来自本地队列；`presenceList()` 额外把“本地队列已空但 durable 条目仍有 `turnId`”的会话算作 `running`，覆盖异常收口后提升的 Turn。presence 不反向阻塞命令：命令可用性继续只用 `TuiRunController.runtime()`。

### 2. 帧 fan-out 在活动过滤之前

`applyFrame` 先 `trackFrame(frame)`，再判断是否活动会话决定是否折叠 transcript。`trackFrame` 只认三种事实：

- `user`：补标题（首个非空 user 文本，80 字符截断，与 Agent `firstUserMessageTitle` 一致）、置 `openTurnId`、清除 attention。
- 带 `turnId` 的 `text` / `reasoning` / `tool-call` / `tool-result`：置 `openTurnId`。
- `turn-end`：清 `openTurnId`，写 `outcome`（`turnOutcomeOfItemStatus`）。

其余条目（含新增的 `compaction`）一律走 `other`，只推进 `seq`，不改运行事实。每会话用独立 `seq` 游标去重；重复投递的帧不会重复通知。

### 3. 完成通知只在非活动会话的 `turn-end` 上发

- `completed` → `success` 通知，`failed` → `error` 通知（附 `turn-end.errorText`，有则展示），`aborted` 不通知。
- 通知直接由帧触发，不等待本地 `busy` 翻转，因此帧与队列两种到达顺序都只通知一次。
- 活动会话的 `turn-end` 只更新 `outcome`，不发通知（transcript 本身就是反馈）。
- 通知 key 为 `session-turn-end:<conversationId>`：同一会话重复完成替换旧通知，不堆叠。
- attention 在后台完成/失败时置位，切回该会话（`initialize` / `switchConversation` / `reset`）或该会话出现新 `user` 条目时清除。
- 发送/等待失败没有 `turn-end` 帧：`reportFailure` 对后台会话调用 `store.noteSessionFailure`，保证 pill 的 `failed` 计数不依赖帧存在。

### 4. 后台 pill 只表达非活动会话

`BackgroundSessions` 使用 `backgroundCounts(sessions, activeConversationId)`，格式为 `● N running · N queued · ! N failed · ✓ N done`：

- `running` / `queued` 是仍在进行的量。
- `failed` / `done` 只统计 `attention` 且当前 `idle` 的会话，即“未查看的完成”；已切回查看或已重新提交的会话不再计入。
- 没有非活动内容时不渲染，不占行；活动会话继续由 Spinner 与 StatusLine 表达。

### 5. 目标切换与释放

- `localTarget.activate` / `remoteTarget.activate` 在切换视图前 `store.setSessionRuntimes(controller.sessions())`，整体替换 presence，避免残留上一个目标的计数。
- `remoteTarget.activate` 改用 `controller.activeSession`（缺省回退初始 session）；`/new` 之后切回远程不再刷新错会话。
- `localTarget.dispose` / `remoteTarget.dispose` 调用 `controller.closeAll()`，关闭全部已注册会话，不再泄漏后台句柄。
- `state.activeConversationId` 成为活动会话的唯一来源，删除了 store 的私有同名字段。

## 影响表面

- 后台会话运行/排队时底部出现计数；完成后出现通知并计入 `done`/`failed`。
- 切回后台会话时 attention 清除，pill 数量随之减少。
- 状态行仍只显示活动会话的 `phase`；后台进度不再让界面误报 idle。
- 目标切换会重建后台计数；`/new` 之后远程目标回到控制器当前会话。
- 历史列表、命令 access、transcript 折叠、远程协议与持久化不变。

## 曾考虑的替代方案

- **`SessionRunQueue.onFinished` 作为完成事实：** 舍弃。远程完成没有 `errorText`，覆盖不了提升的 Turn，且会与 `turn-end` 形成双源。
- **每个会话单独订阅帧 bus：** 舍弃。宿主目前只有单一广播口，重复订阅会让同一帧进入两套投影；`viewStore` 已是唯一写入点。
- **轮询 `refresh()` 获取后台状态：** 舍弃。制造第二套读取路径与竞态，且会把完整 transcript 拉回前端。
- **把后台 transcript 也折进 `TuiViewStore`：** 舍弃。单前台视图只需要 presence；折叠会让游标、压缩边界与选区都变成每会话一份。
- **用本地 `busy` 跃迁触发通知：** 舍弃。`turn-end` 与 `wait` 返回顺序不固定，会漏报或重复；durable 帧才是完成事实。
- **保留 store 私有 `activeConversationId`：** 舍弃。presence、pill 与目标切换都要读它，第二份副本会与 `state` 漂移。

## 后果与防回退

- `applyFrame` 必须先 `trackFrame` 再做活动过滤；不得把后台帧重新丢弃。
- presence 的完成事实只能来自 durable `turn-end` 与显式 `noteSessionFailure`；不得新增本地完成推断。
- 通知只在非活动会话的 `completed` / `failed` 上发；`aborted` 与活动会话不得通知。
- `seq` 去重按 `conversationId` 独立维护；删除会话时必须同步删除游标，避免重新注册后吞帧。
- `setSessionRuntimes` 是替换式发布，不得改成增量合并；否则已删除会话会继续出现在 pill 里。
- pill 只统计非活动会话，`done` / `failed` 必须与 `attention` 一致；不得把历史所有成功会话计入。
- `remoteTarget.activate` 不得再固定使用创建时的 `session`；`dispose` 不得只关闭一个会话。
- 后台帧的 `seq` 缺口不做本地补洞；远程重连时后台 `outcome` 可能延迟，属于已知限制，不得用轮询掩盖。

## 验证

- `apps/cli/test/tui/app/sessionPresence.test.ts`：标题 trim / 80 字符截断、首个 user 消息、`user` / `turn-end` 三态 / `turn-progress` / `other` 映射、非活动计数与 attention 语义、`samePresence`。
- `apps/cli/test/tui/app/viewStore.test.ts`：
  - 后台 `user` + `turn-end` 不折叠活动视图，更新 presence 并通知一次；同 `seq` 重放不重复通知。
  - 活动会话 `turn-end` 不通知；`aborted` 记录终态但不通知。
  - 切到后台会话清除 attention；删除 runtime 后重新注册可以从头消费帧。
  - `noteSessionFailure` 把无帧失败计入 pill。
- `apps/cli/test/tui/runController.test.ts`：前后台事实同时发布；后台完成只更新 presence 不改活动 phase；删除非活动会话后 presence 移除；`closeAll` 关闭全部会话。
- `apps/cli/test/tui/chrome/backgroundSessions.test.tsx`：只在活动会话时不渲染、running/queued 计数、failed/done 分离。
- 命令：`pnpm --filter @answra/cli test`（87 个文件、652 个用例通过）、`pnpm --filter @answra/cli typecheck`、`pnpm exec biome check apps/cli/src/tui apps/cli/test/tui`、`pnpm architecture:check`、`pnpm notes:check`。
