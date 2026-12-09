# Note：CLI `/sessions` 合并 live 会话并支持停止/删除与 `/exit` 确认

状态：已实施

## 问题

Phase 1 完成后，后台会话已经可见（pill + 完成通知），但 `/sessions` 仍是纯历史浏览器：

- 面板只读 `ConversationSessionSummary`，没有运行态、排队数与 attention；后台会话必须切过去才知道状态。
- 后台运行中不能停止，也不能删除；删除还要求活动会话空闲，与“后台会话继续跑”相互矛盾。
- 活动会话被命令 access 拦住时，`/exit` 是 `idleOnly`，后台有任务就退不出去。
- 提案里的 `Shift+↓` 没有接线。

完整设计见 [CLI TUI 多会话并行](../../proposed/feature/2026-12-08-cli-multi-session-parallel.md)。本 Note 记录 Phase 2。

## 涉及范围

- 代码/模块：
  - `apps/cli/src/tui/panels/sessions/sessionRows.ts`（新增）：live presence 与历史摘要的合并行模型、状态列与时间列。
  - `apps/cli/src/tui/panels/SessionsPanel.tsx`、`panels/panel.ts`：live 行、`x` 停止、`Ctrl+D` 仅 idle 删除。
  - `apps/cli/src/tui/panelHandlers.ts`：`stopSession` 端口。
  - `apps/cli/src/tui/runController.ts`：`cancelSession(conversationId)`；删除拆成“后台/历史”与“当前会话”两条路径。
  - `apps/cli/src/session/codingSession.ts`：`deleteConversation(id)` 只转发宿主。
  - `apps/cli/src/tui/commands/access.ts`、`commands/catalog.ts`：面板删除与 `/exit` 的 access。
  - `apps/cli/src/tui/exitConfirmation.ts`（新增）：`/exit` 的二次确认窗口。
  - `apps/cli/src/tui/runTui.tsx`、`app/App.tsx`：`Shift+↓` 入口与 `/exit` 确认。
- 测试：`sessionRows.test.ts`（新增）、`sessionsPanel.test.tsx`、`exitConfirmation.test.ts`（新增）、`runController.test.ts`、`panelHandlers.test.ts`、`tui.render.test.tsx`、`commands.test.ts`。
- 表面：只改 CLI TUI 与会话用例；不改 Agent 事件、`SessionFrame`、远程协议、SQLite schema 或桌面端。

## 决定

### 1. 行模型：live 在前、历史在后、按 `conversationId` 去重

`sessionListRows(live, history)` 是纯函数：

- live 行保留 presence 的标题、`status`、`queued`、`attention`、`outcome`；历史摘要只补 `updatedAt`，不覆盖运行事实。
- 历史行状态固定 `idle`；同一 `conversationId` 已有 live 行时不再渲染第二份。
- 状态列：running `●`、cancelling `◌`、未查看 failed `!`、未查看 completed `✓`、live idle `·`、纯历史空白。
- 时间列固定 16 列：有摘要用 `updatedAt`；live 且无摘要用 `running` / `queued N` / `idle` 占位，保证标题列对齐。

面板的 `live` 直接取 `state.sessions`（Phase 1 已由 store 发布），打开面板期间后台完成/停止会实时重绘；`load(cursor)` 仍只负责历史分页，不轮询 `refresh()`。

行数变化时把焦点收回到最后一行，避免 live 会话被删除后焦点越界。

### 2. 停止：按会话取消

`TuiRunController.cancelSession(conversationId)`：

- 活动会话复用 `cancel()`，保留“按 snapshot 取消提升 Turn”的兜底。
- 后台会话优先 `SessionRunQueue.cancel()`；本地队列已空时回退 `CodingSession.cancel()`，覆盖异常收口后提升的 Turn。
- 后台取消只改自己的运行事实，不触碰活动 `phase`。

面板 `x` 只对 running / cancelling / queued 的会话发请求；idle 会话直接提示“无需停止”，不制造空操作。

### 3. 删除：后台/历史不要求活动会话空闲

- `PANEL_ACTION_ACCESS.deleteSession` 改为 `ALWAYS_AVAILABLE`；运行中的目标由控制器按会话拒绝，不再由活动会话状态一刀切。
- 新增 `CodingSession.deleteConversation(id)`：只做宿主转发，不 `requireIdle`、不切换当前会话。
- `TuiRunController.delete` 分两条路径：
  - `conversationId !== 当前会话`：`active.session.deleteConversation(id)`，关闭并移除对应 runtime；不要求活动会话 idle，也不改视图。
  - `conversationId === 当前会话`：沿用 `deleteSession(id)`（要求活动 idle，删除后切到新会话）。
- 目标会话正在运行/排队时仍拒绝；宿主未实现 `deleteSession` 时显式失败，不能只从 Map 移除。
- 面板保留 `Ctrl+D` 二次确认；running / queued 行直接提示“先按 x 停止”，不进入确认态。

### 4. `Shift+↓` 只做入口，能力检查与 `/sessions` 一致

- `App` 的统一 `useInput` 接管 `key.shift && key.downArrow`，调用宿主注入的 `onOpenSessions`。
- `PromptInput` 早已对 `key.upArrow/downArrow` 的 `key.shift` 直接 `return`，不会同时移动光标或翻历史。
- `runTui` 的 `openSessions` 复用 `capabilityDenial("sessions", target.capabilities)`；缺少能力时只提示，不打开空面板。
- 部分终端不上报 `Shift+↓`，`/sessions` 保留为兜底入口。

### 5. `/exit`：运行中先警告，5 秒内第二次才退出

- `catalog.ts` 的 `/exit` 从 `idleOnly("退出")` 改为 `ALWAYS_AVAILABLE`；是否可退由运行事实决定，不再由命令 access 提前拒绝。
- `createExitConfirmation(5000)` 管二次确认：`running === 0` 或已 armed 时返回可退出；否则回调通知并启动 5 秒窗口，超时自动解除。
- `running` 来自 `controller.sessions()` 中 `status !== "idle" || queued > 0` 的数量，活动与后台同一规则。
- 确认后仍由 `exitTui()` 走既有 unmount；后台 Turn 随进程终止。

## 影响表面

- `/sessions` 同时列出 live 与历史会话；运行/未查看状态在行首状态列表达。
- 面板内 `Enter` 切换、`x` 停止、`Ctrl+D` 删除（仅 idle）、`Ctrl+Y` 复制 ID。
- 活动会话运行中也能删除后台空闲会话。
- `Shift+↓` 打开同一面板；终端不识别时 `/sessions` 仍可用。
- 后台有任务时 `/exit` 第一次只警告，5 秒内再次执行才退出。
- 历史分页、标题派生、远程协议与持久化不变；activity / 耗时 / LRU 仍属 Phase 3。

## 曾考虑的替代方案

- **面板自己轮询 `controller.sessions()` 或 `refresh()`：** 舍弃。store 已是唯一发布口，轮询会制造第二套读取路径与竞态。
- **让面板直接读 `TuiRunController`：** 舍弃。面板契约是窄端口，直接读控制器会让 UI 与运行时生命周期耦合。
- **把 stop 建模成新的 run 状态：** 舍弃。取消事实已由 `SessionRunQueue` 与 `turn-end` 表达，再加状态会形成第三个来源。
- **删除后台会话仍走活动会话的 `deleteSession`：** 舍弃。它要求活动会话 idle 且会改绑当前会话，正好与后台删除的场景冲突。
- **`/exit` 用无超时的“第二次确认”：** 舍弃。用户警告后继续工作，很久之后再输入 `/exit` 会直接退出，违背预警目的。
- **`Shift+↓` 绕过能力检查直接开面板：** 舍弃。会让缺少 `sessions` 能力的远程目标打开一个必然报错的面板。

## 后果与防回退

- `sessionListRows` 必须 live 优先并按 `conversationId` 去重；不得让同一会话在列表里出现两次。
- 面板的实时状态只能来自 `state.sessions`；不得新增轮询或 `refresh()` 调用。
- `deleteConversation` 只能转发宿主；不得复制 `deleteSession` 的 `requireIdle` 与切会话逻辑。
- 控制器删除必须按目标是否当前会话分流；后台删除不得要求活动会话 idle，当前会话删除不得放宽 idle 要求。
- 面板的 idle-only 删除检查只是提前提示，运行事实仍以控制器/宿主拒绝为准。
- `/exit` 的确认窗口必须有超时；不得改成永久 armed 或直接退出。
- `Shift+↓` 必须与 `/sessions` 共用能力检查，并保留 `/sessions` 兜底。

## 验证

- `apps/cli/test/tui/panels/sessionRows.test.ts`：live/历史顺序、按 id 去重、live 标题优先、标题回退、状态列六态、时间列格式化与 live 状态占位。
- `apps/cli/test/tui/panels/sessionsPanel.test.tsx`：live 行在历史之前且不重复；`x` 停止 running 会话；idle 会话不调用 stop；running 会话拒绝 `Ctrl+D`。
- `apps/cli/test/tui/exitConfirmation.test.ts`：无运行时立即退出、首次只警告、第二次放行、超时解除、显式解除。
- `apps/cli/test/tui/runController.test.ts`：后台取消只影响自己的 Turn、不改变活动 phase；活动会话运行时可删除后台会话（走 `deleteConversation`）且视图不变。
- `apps/cli/test/tui/panelHandlers.test.ts`：`stopSession` 转发控制器；没有可停止回合时显式失败。
- `apps/cli/test/tui/app/tui.render.test.tsx`：`Shift+↓` 触发注入的入口。
- `apps/cli/test/tui/commands/commands.test.ts`：`/exit` 与只读命令同属 `whileRunning: "allow"`。
- 命令：`pnpm --filter @answra/cli test`（89 个文件、674 个用例通过）、`pnpm --filter @answra/cli typecheck`、`pnpm exec biome check apps/cli/src/tui apps/cli/src/session/codingSession.ts apps/cli/test/tui`、`pnpm architecture:check`、`pnpm notes:check`。
