# Note：桌面本地 Agent worker 崩溃循环与 idle 状态控件连带禁用

状态：已实施

## 问题

本地运行桌面端（无远程连接、无远端 controller）时，连续出现一组互相放大的故障：

- 对话面板回复已经结束、Turn 已经收口，但「历史」「新对话」「清空」三个按钮仍然不可用，用户无法清空、无法开新会话。
- 面试面板点击「清空」直接失败：`Error invoking remote method 'answra:interview:clear-conversation': Error: agent-service-disconnected: Agent worker 已退出 (1)`。
- 对话面板顶部持续闪「本地 AI 服务未连接，正在重连 1/5」，几秒一轮，永远不恢复；面板被清空成空白。
- 面试消息里出现一条红色 `undefined`，没有任何可读原因。
- 用户明确没有连远程，也没有切换模型来源；提示里的「本地 AI 服务未连接」被理解成远程/云端断链，实际是本机 Agent utility process 反复崩溃退出。

日志已经锁定崩溃点：

```text
Error: 会话不存在，无法读写收件箱：active-exam-conversation
    at Oue
    at Yw.create
    at RA.scheduler
    at RA.resumeQueued
    at vh.run
    at async UQ.ensureRecovered
    at async UQ.getSnapshot
    at async Ce
[agent-service] 重连后刷新会话快照失败 Error: agent-service-disconnected: Agent worker 已退出 (1)
```

这不是网络重连，是「崩溃 → 自动重连 → 重连后又触发同一次崩溃」的自触发循环。

日志里的 `active-exam-conversation` 只是崩溃触发点（该内存会话被后台快照刷新登记），不是本次要修的功能；用户实际反馈的是对话模式与面试模式的面板不可用。

## 涉及范围

- 读路径带写副作用：
  - `apps/agent/src/conversation/application.ts`：`getSnapshot()` 曾调用 `ensureRecovered()`，进而 `resumeQueued()` 创建 Scheduler。
  - `apps/agent/src/core/session/sessionRuntime.ts`：`scheduler()` 的派生 Promise 未处理 rejection。
- 领域归属判断：
  - `apps/agent/src/core/transcript/store.ts`、`memoryStore.ts`、`persistence/sqlite/sqliteConversationStore.ts`：缺少「会话是否存在」的显式判据。
  - `apps/agent/src/core/transcript/persistence/sqlite/sqliteInboxStore.ts`：`create()` 对不存在的会话 fail-closed 抛错（行为本身正确，是触发点）。
- 自愈机制：
  - `apps/desktop/src/main/agent/agentService.ts`：`connected` 后自动 `refreshKnownSnapshots()` 全量刷新。
  - `apps/agent/src/client/connection.ts`：`handleExit` 自动开启新一轮重连 episode。
- UI 状态源：
  - `packages/ui/src/app/ChatFeaturePanel.tsx`：`clearDisabledReason` / `historyDisabledReason` 绑定 `replyPending`；函数体内三处 `if (replyPending) return`；断链时清空消息视图。
  - `packages/ui/src/app/useConversationChat.ts`：`replyPending` 含本地 `sendPending`。
  - `packages/ui/src/app/useConversationView.ts`：非活动会话帧被直接丢弃；`selectConversation` 不结束等待者。
  - `packages/ui/src/components/panels/ChatPanel.tsx`、`ChatHistoryPanel.tsx`：历史/新对话按钮的禁用来源。
  - `packages/ui/src/modelFailure.ts`：`undefined` 被 `String()` 成 `"undefined"`。
- 文案表面：连接提示把本机 worker 崩溃描述为「服务未连接 / 正在重连」。
- 并行会话：本轮明确不作为已支持能力，只记录当前阻塞点与改造前提。

## 根因

### R1：快照是读操作，却会启动执行

`ConversationApplication.getSnapshot()` 在返回快照前调用 `ensureRecovered()`；恢复协调器随后走 `resumeQueued → scheduler() → inbox.create()`。一次纯读取（刷新界面）会创建 Scheduler、写 inbox、续跑 queued Turn。这是本轮的架构级根因。

### R2：未知 scope 被当成「旧版 conversation」

`getSnapshot()` 的判据曾是 `scope === undefined || scope === "conversation"` 就恢复。`active-exam-conversation` 是截图答题的内存会话，worker 重启后 SQLite 没有 `sessions` 行，`scopeOf()` 返回 `undefined`，于是被当成旧版 conversation 执行恢复；`SqliteInboxStore.create()` 的 `requireSession()` 查不到会话，抛「会话不存在，无法读写收件箱」。

「未知」和「缺 scope 的旧会话」是两件事，原实现没有判据可以区分。

### R3：一行裸 `.then` 把单会话错误升级成进程退出

`sessionRuntime.ts` 中：

```ts
const created = this.inbox.create(sessionId).then(() => Scheduler.create({ ... }));
void created.then((scheduler) => this.readySchedulers.set(sessionId, scheduler));
created.catch(() => { ... });
```

`created.catch(...)` 只挂了 `created` 本身；`created.then(...)` 派生出的新 Promise 没有 rejection handler。Node 22 下这是 unhandled rejection，utility process 直接 `exit(1)`。`dispose()` 里也有同样形态的裸 `.then`。

### R4：两套「自愈」叠在崩溃循环上

`agentService` 在状态变为 `connected` 时自动 `refreshKnownSnapshots()`，遍历所有 `knownConversationIds` 取快照；answer 会话被登记进集合，于是每次重连都重新踩一次 R2。与此同时 `connection.handleExit` 自动开新 episode（上限 5 次）。两套机制叠在自触发崩溃链上，就是无限「正在重连 1/5」。

### R5：UI 启用状态来自可能永不收口的本地 flag

`replyPending = activeTurnId || activeMessageId || sendPending`，同时驱动清空与历史。`sendPending` 等 `waitForOutcome(turnId)`，等待者只由当前活动会话的 `turn-end` 帧 resolve；非活动会话帧被直接丢弃，`selectConversation` 又不结束等待者。真正的永久挂起入口是「发送中切换会话」，而它当时被三处 `if (replyPending) return` 掩盖着。

### R6：断链清空视图

聊天、答题、回复条在 `reconnecting/unavailable` 时调用 `clearMessages()`，用户看到对话消失，而不是「进程没跑、内容还在」。

### R7：错误文案缺兜底

`modelFailure.ts` 对非 Error 使用 `String(error)`；以 `undefined` reject 时渲染成红色 `undefined`。

### R8：术语错误

`本地 AI 服务未连接` 指的是本机 Agent utility process，不是远程连接、不是模型端点。

## 决定

1. **读不写**：`ConversationApplication.getSnapshot()` 变成纯读，不触发恢复、不创建 Scheduler；未知会话返回空快照。恢复只允许由 `createConversation` / 发送 / 续跑这类写入型入口触发。
2. **未知 ≠ 旧版**：给 `ConversationStore` 增加 `exists(conversationId)`；`ensureRecovered` 先校验「存在」与 scope，非 conversation 或不存在直接给出可读错误。
3. **失败隔离**：`SessionRuntime.scheduler()` 的后台登记改为带 rejection handler 的 `.then(onFulfilled, onRejected)`，失败时清缓存；`dispose()` / `shutdown()` 容忍创建失败，不再复制未处理拒绝。
4. **删除错误的自愈**：`handleExit` 只把状态迁移到 `unavailable`，不自动重连；删除 `connected` 自动全量刷新、`knownConversationIds` 与 `trackConversation`。`ensureStarted()` 保留按需启动。
5. **单一状态源**：`useConversationView` 新增 `abortPendingWaits()`，切换会话与断链都结束等待者但保留消息；历史/新对话不再有任何禁用来源；清空只看权威 `activeTurnId`。
6. **断链不清屏**：对话面板的断开 effect 只清失败原因并收口发送态，不再 `clearMessages()`，历史内容仍可见。
7. **文案与兜底**：连接提示改为「本地 Agent 进程未运行」；`toUserFacingFailure` 对空值/非 Error 统一回退到调用方给的兜底文案。

## 修复

| 位置 | 实际修改 |
| --- | --- |
| `conversation/application.ts` `getSnapshot()` | 纯读：`exists` 为 false 返回空快照，否则 `store.load`；不调用恢复 |
| `conversation/application.ts` `ensureRecovered()` | 非 conversation scope 报「不属于对话领域」；不存在报「会话不存在，无法恢复」 |
| `core/transcript/store.ts` + 两个实现 | 新增 `exists()`；SQLite 把磁盘行也算事实 |
| `core/session/sessionRuntime.ts` `scheduler()` | 派生 Promise 双参数 `then`；失败清 `schedulers` / `readySchedulers` |
| `core/session/sessionRuntime.ts` `dispose()` / `shutdown()` | 容忍创建失败，不再产生未处理拒绝或让退出屏障整体失败 |
| `client/connection.ts` | `handleExit` 只发 `unavailable(reason: worker-exit)`；删除 `reconnect` 分支 |
| `desktop/main/agent/agentService.ts` | 删除自动全量刷新、`knownConversationIds`、`trackConversation` 与相关常量 |
| `ui/useConversationView.ts` | `selectConversation` 与 `clear` 共用 `settlePendingWaits`；导出 `abortPendingWaits` |
| `ui/useConversationChat.ts` | 透出 `abortPendingWaits`；端口缺失提示改为本地 Agent 进程 |
| `ui/ChatFeaturePanel.tsx` | 断链只清失败 + 收口发送；历史/新对话移除早退；清空只看 `activeTurnId`；删除当前运行中的会话给出可见提示 |
| `ui/ChatPanel.tsx` / `ChatHistoryPanel.tsx` | 删除 `historyDisabledReason` 与历史行禁用，历史/新对话/继续/删除不再灰 |
| `ui/ConnectionNotice.tsx` | 「本地 Agent 进程未运行，正在重启 x/y」/「本地 Agent 进程未运行，请重试」 |
| `ui/modelFailure.ts` | 非 Error / 空值回退到 fallback，不再渲染 `undefined` |

## 曾考虑的替代方案

- **只改 UI 门禁，不动 worker 崩溃链：** 舍弃。历史/新对话依赖 worker，崩溃循环还在，按钮可点只会把失败从「灰按钮」换成「点击报错」。
- **只在 `scheduler()` 补 catch，其余不动：** 舍弃作为主方案。进程不死，但 `getSnapshot` 仍会启动 Scheduler、未知会话仍会被恢复，失败被静默吞掉。
- **在 worker 顶层加 `unhandledRejection` 全局吞掉：** 舍弃。进程状态已经不可信，会把崩溃变成静默半死状态。
- **保留 5 次自动重连，只缩短间隔：** 舍弃。自触发循环下重试越多闪得越凶。
- **把 answer 会话也写入 SQLite 复用普通恢复：** 舍弃。违反「answer 只走内存」，会把一次性截图内容落盘。
- **删除 Agent worker，把会话运行时搬回主进程：** 舍弃。推翻现有隔离边界，风险远大于修这几处。

## 后果与防回退

- 读路径再也不能启动执行：`getSnapshot` 的测试用「会抛错的 inbox」证明只读快照不会进入恢复；任何把 `ensureRecovered` 加回 `getSnapshot` 的改动都会让该测试失败。
- 未知会话不能再按旧版 conversation 恢复：`exists` 是唯一判据；只校验 scope 不足以区分「旧会话」和「不存在」。
- 后台派生 Promise 一律需要 rejection handler：`SessionRuntime` 的测试连续两次提交一个会失败的 inbox，并等待微任务排空；恢复裸 `.then` 会被 vitest 记为未处理拒绝。
- worker 退出不自动重连：`connection.test.ts` 断言 `handleExit` 后 `startCalls` 不增加，只有下一次 `ensureStarted` 才启动；`apps/desktop/test/agentService.test.ts` 断言退出后状态为 `unavailable`、worker 数量不增、后台不再刷新快照，下一次发送才拉起新 worker 并重新下发模型配置。这样 idle 时不再有后台自转，代价是崩溃后第一次操作有一次冷启动延迟。
- 切换会话必须结束等待者：`useConversationView` 的测试断言切换会话与断链都会把在途等待解析为 `aborted`，且断链不会清空 `lastSeq`。
- 历史/新对话不可再被 `replyPending` 连带禁用；清空只看权威 `activeTurnId`，不看可能残留的本地发送态。
- 删除仍保留一个最小保护：删除「当前正在回复的会话」给出可见失败提示，而不是静默 return；其它会话随时可删。
- 恢复顺序未改：仍是收口条目 → 重建 transcript → 续跑 queued Turn。本次只改「谁可以触发恢复」，没有改恢复三步本身。
- `answer` 仍只走内存：worker 重启后 `getSnapshot` 对它返回空快照，不落盘、不恢复。

## 验证

- `pnpm typecheck`：15 个 workspace 全过，0 个 TS 错误。
- 定向测试：
  - `apps/agent`：`sessionRuntime.test.ts`、`connection.test.ts`、`application.test.ts`、`conversationStoreContract.test.ts` 共 43 项通过。
  - `packages/ui`：`useConversationView`、`ChatPanel`、`ChatHistoryPanel`、`ConnectionNotice`、`ReplyActivityTicker`、`modelFailure` 等定向套件通过。
- 新增的防回退测试：
  - `SessionRuntime`：scheduler 创建失败只让本次提交失败，且连续两次失败后没有未处理拒绝。
  - `ConversationApplication`：未知会话读快照不进入恢复（用会抛错的 inbox 证明）；非 conversation scope 拒绝恢复；不存在的会话拒绝恢复。
  - `ConnectionSupervisor`：已连接 worker 退出只迁移 `unavailable`，不自动重启；下一次 `ensureStarted` 才启动。
  - `ConversationStore` 契约：`exists()` 对已创建会话为 true、对未知会话为 false（memory + sqlite）。
  - `useConversationView`：切换会话与断链分别结束在途等待；断链保留消息游标。
  - `ChatPanel`：回复进行中历史与新建对话仍可用。
  - `modelFailure`：`undefined` / `null` / 普通对象不再渲染成 `undefined`。
- `pnpm verify` 全量门禁通过（lint / typecheck / db:check / 全量 vitest / profiles / architecture / tokens / notes）。
- 真实 Windows 11 桌面交互（对话面板 idle 三键、面试清空、手动结束 worker 不再连闪）仍需用户实机验收：本轮只验证了自动化行为。
