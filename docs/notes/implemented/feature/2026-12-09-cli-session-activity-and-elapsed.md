# Note：CLI 后台会话的 activity 与每会话耗时

状态：已实施

## 问题

Phase 2 之后 `/sessions` 已经能看到 live 会话的状态（`●` / `◌` / `!` / `✓`），但看不出两件事：

- 后台会话此刻在做什么：模型在思考、在回复，还是在跑某个工具。
- 这一轮已经跑了多久：运行中会话的时间列显示的是上一次 `turn-end` 写入的摘要时间，越跑越失真。

`TuiSessionPresence` 在提案里预留了 `activity` 与 `startedAt`，Phase 1/2 都没接。完整设计见 [CLI TUI 多会话并行](../../proposed/feature/2026-12-08-cli-multi-session-parallel.md) 的 Phase 3。

## 涉及范围

- 代码/模块：
  - `apps/cli/src/tui/app/sessionPresence.ts`：activity 词汇表与帧映射；presence 增加 `activity` 与 `startedAt`；`samePresence` 纳入两个新字段。
  - `apps/cli/src/tui/app/viewStore.ts`：presence 记录保存 `activity` / `startedAt`，`turn-end` 与运行期失败清除 activity。
  - `apps/cli/src/tui/runController.ts`：按队列 `busy` 跃迁维护每会话 `startedAt`，随 `sessions()` 发布。
  - `apps/cli/src/tui/panels/sessions/sessionRows.ts`：行模型携带 activity/startedAt；耗时格式化与 activity 列预算。
  - `apps/cli/src/tui/panels/SessionsPanel.tsx`：计时 ticker、activity 列渲染。
- 测试：`sessionPresence.test.ts`、`viewStore.test.ts`、`runController.test.ts`、`panels/sessionRows.test.ts`、`panels/sessionsPanel.test.tsx`。
- 表面：只改 CLI TUI 的会话列表与 presence 投影；不改 Agent 事件、`SessionFrame`、远程协议、SQLite schema 或桌面端。

## 决定

### 1. activity 只从 durable 条目派生

`presenceFrameOf` 在同一处把条目的 payload 翻译成动作，词汇固定为一处：

| 条目 | activity |
| --- | --- |
| `user` | 等待模型 |
| `reasoning` | 思考中 |
| `text` | 回复中 |
| `tool-call` | 运行 `<toolName>`（空名回退「调用工具」） |
| `tool-result` | 等待模型 |

- 只有 durable 条目能说明「在干什么」：本地队列只知道 sending/queued，不知道模型阶段与工具。
- `tool-result` 归到「等待模型」而不是保留上一个工具名：结果已返回、下一次模型调用尚未产出，这条更准确。
- `compaction` 仍走 `other`：它没有 `turn-end` 收口，若拿来当 activity 会永久停留。
- `turn-end` 与 `noteSessionFailure` 清除 activity；`samePresence` 比较它，保证动作变化能触发重绘。

### 2. 耗时由控制器记起点，面板本地计时

- `SessionRuntime.startedAt` 在 `sync` 里维护：`runs.busy` 为真时只在首次记录，连续排队不重置；回到空闲即清除。
- 起点随 `TuiSessionRuntimeFact.startedAt` 发布，store 只做搬运，不自己读时钟；这符合「开始时间归控制器」的所有权划分。
- 面板用一个 `setInterval(1000)` 的本地 `now` 触发重绘，只在存在「live + running + 有 startedAt」行时启动，离开该状态即清理。
- `sessionRowStamp(row, now)` 要求显式传入 `now`：纯函数可测，也避免渲染路径里隐式读时钟。

### 3. 时间列优先耗时，activity 列按预算让位

- 运行中的行时间列显示 `1m05s` / `1m05s +2`；空闲与历史行仍是摘要时间或状态占位。
- activity 段最多 20 列、最少 8 列；标题至少保留 16 列。终端不够宽时 activity 整段让位，标题不被挤成一条缝。
- 活动会话运行时的 activity 不进 Spinner，也不进后台 pill：pill 只回答「有几个在跑」。

## 影响表面

- `/sessions` 的运行中行显示当前动作与耗时，`x` 之后耗时消失、状态回到 idle。
- 后台会话切换、停止、删除、`/exit` 确认的行为不变。
- 终端较窄时 activity 自动隐藏，列表列对齐不变。

## 曾考虑的替代方案

- **用本地队列 `sending/queued` 当 activity：** 舍弃。它只覆盖提交阶段，模型与工具阶段全是盲区。
- **每秒把 elapsed 写进 view store：** 舍弃。会制造第二个时钟状态并让整棵 UI 每秒全量渲染；面板本地 ticker 足够。
- **记录 `lastFinishedAt` 并在 idle 行显示「刚完成」：** 舍弃。历史行已有 `updatedAt`，再加一个时间字段只会让列表出现两套时间语义。
- **让 activity 常驻 idle 行当「上次动作」：** 舍弃。会被误读为仍在运行。
- **给 activity 固定 20 列宽：** 舍弃。60 列终端上标题会被压到不可读。

## 后果与防回退

- activity 文案只能来自 `sessionPresence.ts` 的映射；UI 不得自己拼「正在……」，也不得用队列阶段冒充模型阶段。
- `turn-end` 必须清除 activity；`tool-result` 不得保留上一个工具名。
- 耗时起点只能由控制器在 `busy` 跃迁时写；不得在 store 或面板里推测开始时间。
- `sessionRowStamp` 必须显式接收 `now`；不得改回隐式 `Date.now()`。
- 计时 ticker 只能在存在计时行时运行；不得在空闲列表上常驻定时器。
- 空闲后台会话的 LRU 回收仍属 Phase 3b，本次不做，也不得顺手关会话。

## 验证

- `apps/cli/test/tui/app/sessionPresence.test.ts`：user 帧即「等待模型」；四种条目映射；空工具名回退；`samePresence` 对 activity/startedAt 变化返回 false。
- `apps/cli/test/tui/app/viewStore.test.ts`：activity 与 startedAt 进入 presence；`turn-end` 后两者清除。
- `apps/cli/test/tui/runController.test.ts`：运行中发布 `startedAt`，回到 idle 后清除。
- `apps/cli/test/tui/panels/sessionRows.test.ts`：耗时优先于摘要时间、idle 回落摘要时间；`formatSessionElapsed` 的秒/分/时与负值；activity 列预算的上限与让位。
- `apps/cli/test/tui/panels/sessionsPanel.test.tsx`：运行中行同时显示 activity 与 `1m05s`。
- 命令：`pnpm --filter @answra/cli test`（89 个文件、691 个用例通过）、`pnpm --filter @answra/cli typecheck`、`pnpm verify`。
