# Note：CLI 删除会话后释放宿主运行时

状态：已实施

## 问题

`/sessions` 面板与 `/delete` 删除会话时只删了持久化条目，agent 宿主内的运行时状态全部残留：

- `SqliteConversationStore.delete` 会删 `session_items`、`session_inbox`、`sessions` 三张表并清掉 store 自己的缓存，但删除路径不经过 `CodingApplication`，因此 `SessionRuntime` 里的 `TurnScheduler` 没有被释放。
- 残留的 scheduler 持有 `turns: TurnProjection[]`，其中每个 Turn 的 `input?: ConversationMessage` 是用户输入正文；`finishedTurns` 还持有 `errorText` 与 messageId。也就是说，用户看到会话已从列表和磁盘消失，消息正文仍留在进程内存里。
- `CodingApplication.tokens` 与 `SessionRecoveryCoordinator` 的 `recovered` / `inFlight` 标记同样跟随 conversationId 残留。
- `CodingSession.close()` 只置位 `closed`，不清 `snapshot`；`runTui` 对启动会话持有引用，删除后整份 transcript 缓存仍可达。
- 若同一 conversationId 再次打开，旧 scheduler 会被复用，投影与已重建的条目 `seq` 不一致。

根因是两条会话清理路径走岔了：`clearConversation` 走了 `cancelSession` → `recovery.forget` → `forget`，而删除走的是 `catalog.delete`，从来没有释放运行时。

## 根因

- 删除入口只认识 `ConversationSessionCatalog.delete`，而释放运行时的能力在 `CodingApplication` / `SessionRuntime` 内部，没有暴露给宿主。
- `CodingSession.close()` 被当作「关闭会话」使用，但它只置位 `closed`，既不清缓存也不通知宿主。
- 宿主没有「删除会话」的组合入口，本地 CLI 与远程 host 各自直接调 `catalog.delete`，遗漏点因此无法被单点修正。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/coding/application.ts`：新增 `releaseConversation()`，组合取消、令牌清理、恢复标记清理与 `sessionRuntime.forget()`。
  - `apps/agent/src/coding/host.ts`：`CodingHost` 新增 `deleteConversation()`，统一「先删持久化条目、再释放运行时」的顺序。
  - `apps/cli/src/adapters/agentCodingHost.ts`：`deleteSession` 改为调用宿主组合方法，不再只调 `catalog.delete`。
  - `apps/cli/src/remote/host/commandPort.ts`：远程 host 把 catalog 注入 `startCodingHost`，`deleteSession` 同样走组合方法。
  - `apps/cli/src/session/codingSession.ts`：`close()` 清掉 `snapshot` 缓存。
- 测试：`apps/agent/test/coding/application.test.ts`、`apps/cli/test/adapters/agentCodingHost.test.ts`。
- 表面：只改本地与远程 CLI host 的删除路径；不改 Agent 事件、`SessionFrame`、远程协议、SQLite schema 或桌面端。空闲会话 LRU 回收（Phase 3b）本次不做。

## 决定

### 1. 释放运行时是独立用例

`CodingApplication.releaseConversation(conversationId)` 只做四件事：

1. `sessionRuntime.cancelSession(sessionId)`：中止并等待活动 Turn 收口，避免释放与落账交错；
2. `tokens.delete(conversationId)`：删除后不应再持有该会话的访问令牌；
3. `recovery.forget(sessionId)`：下次同 ID 打开必须重新执行恢复，不能跳过；
4. `sessionRuntime.forget(sessionId)`：丢弃 scheduler 与投影，释放正文副本。

它不写 store。删除不等于清空，不能给已删会话补写 `sessions` 行或条目；持久化删除仍由 catalog 负责。

### 2. 删除顺序固定为先删条目、再释放

`CodingHost.deleteConversation()` 先 `catalog.delete`，再 `runtime.releaseConversation`：

- `catalog.delete` 带「当前回复尚未完成，不能删除会话」守卫。先释放会先把活动 Turn 取消，等于绕过这条守卫。
- 删除成功后会话已空闲，此时释放只做 `forget`，不会再补写终态条目。
- 顺序反过来时，若仍有排队 Turn，`scheduler.dispose()` 会为已删会话补写 aborted 记录。

CLI 本地适配与远程 host 都只调用这一个宿主方法，不各自拼 Remove 步骤。

### 3. `close()` 只清缓存，不承担删除语义

`CodingSession.close()` 仍然只关闭本地对象，但顺手清空 `snapshot`：`runTui` 等宿主可能长期持有该对象引用，不清会保留整份 transcript。真正的跨会话释放由 `releaseConversation` 负责，二者不合并。

## 修复

- `CodingApplication` 新增 `releaseConversation()`，把「取消 → 清令牌 → 清恢复标记 → `forget` 调度器」固化为一个用例。
- `CodingHost` 新增 `deleteConversation()`，固定「先 catalog 删除、再运行时释放」的顺序；本地 CLI 适配与远程 host 都只调用它。
- `CodingSession.close()` 清空 `snapshot`，避免宿主长期持有的引用继续留住 transcript。
- 回归测试覆盖删除顺序、无 catalog 时显式失败、释放时中止活动 Turn 并丢弃未投递 steer。

## 曾考虑的替代方案

- **只在 CLI 适配层调用 `sessionRuntime.forget`：** 舍掉。`SessionRuntime` 是宿主内部构造，CLI 拿不到；暴露它会把内部状态机泄漏成跨包契约。
- **先释放再删条目：** 舍掉。会绕过 catalog 的未完成回复守卫，并让取消产生的终态写入已删会话。
- **让 `releaseConversation` 顺带 `store.clear`：** 舍掉。清空会重写 `sessions` 行与游标，删除后重新出现一条空会话，与「删除」语义冲突。
- **删除时直接 `host.shutdown()`：** 舍掉。会关闭共享 SQLite，影响其他仍在使用的会话。
- **本期按数量做 LRU 淘汰：** 暂不做。当前每个空闲会话只占一份 transcript 缓存与一个小 scheduler；`close()` 加释放路径已能保证删除不再累积。是否设上限、参数取值留到实际使用后再决策。

## 后果与防回退

- 删除任意会话后，该会话的 scheduler、transcript 正文副本、令牌与恢复标记不再驻留宿主内存。
- 同一 conversationId 删除后重新创建，必须从空条目重新建投影，不复用旧 scheduler。
- 删除仍必须先删持久化条目再释放运行时；不得为了「省一次调用」把顺序颠倒。
- `clearConversation` 与 `deleteConversation` 语义保持分离：清空保留会话身份，删除移除会话身份。
- `close()` 不得再承担释放宿主状态的责任；跨会话释放只能走 `releaseConversation`。

## 验证

- `apps/agent/test/coding/application.test.ts`：
  - 「deletes durable rows before releasing the conversation runtime」断言 `catalog.delete` 先于 `releaseConversation`；
  - 「refuses to delete when the host has no session catalog」保证无 catalog 时显式失败；
  - 「aborts the active run and drops undelivered steers when a conversation is released」覆盖释放会中止活动 Turn、丢弃未投递 steer、不复活已取消消息。
- `apps/cli/test/adapters/agentCodingHost.test.ts`：`deleteSession` 委托给宿主 `deleteConversation`，不再只调 catalog。
- 命令：`pnpm --filter @answra/agent test`、`pnpm --filter @answra/cli test`、`pnpm verify`。
