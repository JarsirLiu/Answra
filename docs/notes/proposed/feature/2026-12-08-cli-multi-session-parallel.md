# Note：CLI TUI 多会话并行与后台会话可见性

状态：提案

## 问题

运行时已按 `conversationId` 隔离会话，`TuiRunController` 已有多个 runtime 与独立队列，后台 Turn 会继续执行；缺的是 CLI 产品层：

1. `/new` 是 `idleOnly`，控制器又用 `runtime.runs.busy` 拒绝一次；即使放开，`createNew` 仍复用同一个 `CodingSession.startNewConversation()` 并删除旧 runtime，会破坏后台会话。
2. `TuiViewStore` 丢弃非活动 `sessionId` 的帧，状态行只看活动会话；后台在跑时界面和空闲一样。
3. 后台完成没有通知：只有发送失败与 `steered` 有通知。
4. `/sessions` 只读持久化摘要，没有运行态、排队数，也不能停止会话；摘要本身不含 running 字段。
5. 退出直接 `host.shutdown()`，后台 Turn 被静默终止；删除非活动会话还要先切回去。
6. `localTarget.dispose` 只关活动会话；`remoteTarget.activate` 固定刷新初始 session，多会话后会切错。

## 涉及范围

- 代码/模块：`apps/cli/src/tui/runController.ts`、`sessionRunQueue.ts`、`app/viewStore.ts`、`app/App.tsx`、`chrome/`、`panels/SessionsPanel.tsx`、`panels/panel.ts`、`panelHandlers.ts`、`commands/catalog.ts`、`handlers/session.ts`、`handlers/meta.ts`、`targets/*`、`apps/cli/src/session/codingSession.ts`。
- 测试：`apps/cli/test/tui/**`、`apps/cli/test/remote/**`。
- 表面：只改 CLI 终端 UI 与 CLI 会话编排；不改 Agent 事件、`SessionFrame`、远程协议、SQLite schema 或桌面端。
- 相关 Note：[Turn steer 与 queue](../../implemented/architecture/2026-12-03-turn-steer-and-queue-inbox.md)、[CLI 命令 access](../../implemented/architecture/2026-11-17-cli-tui-command-access-policy.md)。

## 提案

### 形态

单前台 transcript + 后台会话，不做分屏、多焦点或多目标。多个完整 conversation 在同一 TUI 进程内并行；后台只保留轻量 presence，不折叠完整 transcript。会话身份是 `conversationId`，标题只做展示派生，不落盘。

### 状态所有权

| 事实 | 所有者 |
| --- | --- |
| 注册会话、`busy` / `cancelling` / 排队数 / 开始时间 | `TuiRunController`（`runtimes` + `SessionRunQueue`） |
| Turn 完成（completed / failed / interrupted、`errorText`） | durable `turn-end` 条目帧 |
| 标题、activity、attention、通知 | `TuiViewStore` |
| 历史会话列表 | `ConversationSessionSummary` |

- `TuiRunController.sessions()` 返回运行事实；`sync(runtime)` 每次都调用 `store.setSessionRuntimes(...)`，再判断是否为活动会话更新 phase。
- `TuiSessionPresence`：`{ conversationId, title, status: "running" | "cancelling" | "idle", queued, activity?, attention, lastOutcome?, startedAt?, lastFinishedAt? }`。
- `status`：`cancelling` 优先；`busy || openTurnId !== undefined` 为 running。`openTurnId` 由 durable 条目的 `turnId` 置位、`turn-end` 清除，覆盖异常收口后提升的 Turn。
- `title`：首个非空 user 文本；`initialize` / `switchConversation` / `reset` 从 snapshot 取，之后由 push 的 `user` 条目更新；无文本显示“新会话”。
- 帧 fan-out 在 `applyFrame` / `applyLiveFrame` 的活动过滤之前执行；活动视图折叠逻辑不变。

### 完成事实

只用 durable `turn-end`，不新增 `SessionRunQueue.onFinished`，也不改 `CodingSession.wait` 签名：

- 远程 `ConversationQueueCompletion` 没有 `errorText`，帧里的 `turn-end.errorText` 才是可展示原因。
- `turn-end` 覆盖所有 Turn（含提升出来的），本地 waiter 只覆盖自己提交的那一个。
- 通知只在非活动会话的 durable `turn-end` 上立即发一次，按会话 `seq` 去重；不等待 `busy` 跃迁，帧与队列两种到达顺序都只通知一次。
- `completed` success、`failed` error、`aborted` 不通知；活动会话只更新 `lastOutcome`。
- 打开 `/sessions` 或切回会话清除 attention。

### `/new`、切换、删除、退出

- `createNew`：`createSession(modelConfig, token)` → `open()` → `register()`（保留旧 runtime）→ `store.reset(snapshot)` → `sync()`；只保留压缩中拒绝，去掉 busy 拒绝。`/new` 改 `ALWAYS_AVAILABLE`；`reset` 补 `phase: "idle"`。
- `activate`：保持现有 `refresh()` / 创建并注册路径；允许切到运行中的会话，不取消后台 Turn。
- 删除：目标运行中拒绝；目标是活动会话仍要求活动 idle；非活动 idle 会话新增 `CodingSession.deleteConversation(id)`，只做宿主转发、不检查活动会话是否运行，控制器关闭并从 Map 移除。
- `/exit` 改 `ALWAYS_AVAILABLE`：后台有 running 时第一次只警告，第二次才退出并中断它们。
- `localTarget.dispose` 关闭全部会话；`remoteTarget.activate` 用 `controller.activeSession`；目标 `activate` 后立即重建 presence。
- `TuiTargetController.switchTo` 继续要求 `runActive === false`：多会话不改变单执行目标约束。

### UI（复刻 Claude Code 信息架构）

- 底部 pill：`● 2 running · 1 queued        shift+↓`，只在有非活动运行/attention 会话时出现；活动会话仍由 Spinner + StatusLine 表达。
- `/sessions` 面板：live presence 在前、历史摘要在后，按 `conversationId` 去重；行格式 `状态 · 标题 · activity · 耗时`；Enter 切换、`x` 停止、`Ctrl+D` 仅 idle 删除、Esc 关闭。
- `Shift+Down` 在 `App` 的统一 `useInput` 中打开面板；`/sessions` 保留（部分终端不上报 shift+方向键）。
- 通知：`后台会话「<title>」已完成。` / `后台会话「<title>」失败：<errorText>`，key 为 `session-turn-end:<id>`。
- 只复刻 Claude Code 的 pill、后台列表、完成通知与 `shift+↓`，不复刻它的 `Ctrl+B` 后台任务语义：那是把当前 query 变成任务，不是切换第二个会话。

### 分阶段

- **Phase 1**：独立 `/new`（已实施，见 [CLI `/new` 创建独立会话](../../implemented/feature/2026-12-09-cli-new-independent-session.md)）；`sessions()` + presence（状态/标题/attention/turn-end 通知）；后台 pill；目标 dispose/activate 修正（已实施，见 [CLI 后台会话 presence 与完成通知](../../implemented/feature/2026-12-09-cli-background-session-presence.md)）。
- **Phase 2**：`/sessions` 合并 live 与历史；`Shift+Down`、`x`、`Ctrl+D`；`deleteConversation`；`/exit` 二次确认（已实施，见 [CLI `/sessions` 合并 live 会话并支持停止/删除与 `/exit` 确认](../../implemented/feature/2026-12-09-cli-sessions-panel-actions.md)）。
- **Phase 3a**：activity reducer、每会话耗时（已实施，见 [CLI 后台会话的 activity 与每会话耗时](../../implemented/feature/2026-12-09-cli-session-activity-and-elapsed.md)）。
- **Phase 3b**：常驻会话上限与 LRU 回收（已实施，见 [CLI 空闲会话常驻上限与 LRU 回收](../../implemented/feature/2026-12-09-cli-idle-session-residency.md)；删除/释放路径已先补齐，见 [CLI 删除会话后释放宿主运行时](../../implemented/bug-fix/2026-12-09-cli-delete-session-releases-runtime.md)）。

### 不做

- 不做并排 transcript、多窗格、多目标并行。
- 不把后台 transcript 折进 `TuiViewStore`，不轮询 `refresh()`，不新增事件通道。
- 不给 `ConversationSessionSummary` 加 running 字段，不持久化运行态。
- 不改 Agent、`SessionFrame`、远程协议与桌面端。

## 影响表面

- 活动会话运行时可 `/new`，旧会话留在后台继续跑。
- 底部出现后台计数；后台完成/失败通知，不自动抢焦点。
- `/sessions` 可切换、停止、删除；历史列表行为保持兼容。
- 后台运行时 `/exit` 需二次确认；确认后后台 Turn 随进程终止。
- CLI 远程 controller 获得同一能力；远程 host、协议与桌面不受影响。

## 曾考虑的替代方案

- **并排多窗格 / 多 transcript：** 舍弃。Ink 单实例下高度、焦点与滚动会变成第二套布局系统；Claude Code 也是单前台 + 后台面板。
- **每个会话独立进程或 Ink 实例：** 舍弃。需要 PTY 与进程间协调，超出产品层范围。
- **复用同一个 `startNewConversation()`：** 舍弃。会改绑旧 runtime 的 conversationId、队列与等待者。
- **照搬 `Ctrl+B` 后台任务：** 舍弃。那是同会话 fork，不是第二个会话。
- **用 `onFinished(outcome)` 作为完成事实：** 舍弃。远程没有 `errorText`，覆盖不了提升 Turn，且会与帧形成双源。
- **持久化 running 或给摘要加字段：** 舍弃。运行态是进程内瞬态，重启会出现幽灵 running。

## 验收标准

- 可观察：运行中 `/new` 立即新会话，切回旧会话仍在输出；两个后台会话显示 `2 running`；完成后通知且 attention 可清除；`/sessions` 可 Enter/`x`/`Ctrl+D`；后台失败显示原因；`/exit` 二次确认。
- 自动化：`runController.test.ts`（并行 runtime、保留旧会话、dispose 全部）、新增 `sessionPresence.test.ts`（标题、turn-end 三态、两种到达顺序、aborted 不通知、去重）、`viewStore.test.ts`（后台帧不折叠活动视图）、`sessionsPanel.test.tsx`、`runTui.test.ts`、远程目标 activate 测试。
- 命令：`pnpm --filter @answra/cli test`、`pnpm notes:check`、`pnpm verify`。
- 实机：Windows Terminal 与 VS Code 集成终端并行两个会话，切换不丢内容；`Shift+Down` 不可用时 `/sessions` 仍可用。

## 风险

- **快捷键差异**：部分终端不上报 `Shift+Down`，必须保留 `/sessions`。
- **断线漏报**：重连只校正活动会话的 snapshot；后台 attention 可能延迟到重新激活，不补发通知。
- **顺序竞态**：`turn-end` 与 `busy` 顺序不固定，presence reducer 必须两种顺序都只通知一次。
- **误用 presence**：`TuiRuntime.runActive` 仍只表示本地队列/活动 snapshot；帧派生的 running 只用于展示，不能拿来阻断命令。
- **内存**：每个后台会话持有 `CodingSession` 与最近 snapshot；回收必须调用宿主 `releaseConversation`（或组合删除 `deleteConversation`），只 `close()` 不释放宿主状态。删除/释放路径见 [CLI 删除会话后释放宿主运行时](../../implemented/bug-fix/2026-12-09-cli-delete-session-releases-runtime.md)；常驻上限与 LRU 策略见 [CLI 空闲会话常驻上限与 LRU 回收](../../implemented/feature/2026-12-09-cli-idle-session-residency.md)。
- **删除一致性**：宿主未实现 `deleteSession` 时必须失败，不能只从 Map 移除。
