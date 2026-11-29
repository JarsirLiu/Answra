# Note：清空会话后下一次发消息报「会话不存在」

状态：已实施

## 问题

桌面对话面板点击「清空」后，再发消息直接失败：

```text
Error invoking remote method 'answra:conversation:send':
Error: 会话不存在，无法初始化条目：chat-…
```

同一根因还会让 Turn 收口写条目失败、`turn-end` 帧不发布，UI 的 `replyPending` 永久为真：历史 / 新对话 / 清空按钮全部灰掉，输入框被禁用，正文末尾的流式光标也不消失。用户看到的是「清空之后整个面板卡死」。

## 涉及范围

- `apps/agent/src/core/transcript/persistence/sqlite/sqliteConversationStore.ts`：`afterMutation("cleared")` 删行与 `create()` 补行的配对
- `apps/agent/src/core/transcript/memoryStore.ts`：暴露 `requireSession` 给子类
- `apps/agent/src/core/transcript/persistence/sqlite/sqliteItemStore.ts`：报错点（不改）
- 受影响领域：`conversation`、`interview`、`coding`，凡使用 SQLite transcript store 的会话清空后下一次发送都受影响
- 相关 Note：[对话与面试清空后的 snapshot 同步](./2026-11-08-conversation-clear-snapshot.md)、[Session 持久化契约](../../proposed/architecture/2026-11-23-session-persistence-contract.md)、[面试会话新建与清空](../feature/2026-11-29-interview-session-new-and-clear.md)

## 根因

`MemoryConversationStore.clear()` 清空内存快照后调用 `afterMutation({ kind: "cleared" })`。SQLite 适配器在该分支调用 `removeSessionRows()`，把 `sessions` 行和 `session_items` 行一起删掉，但**内存中的会话记录仍在**。

下一次发消息走 `ConversationApplication.submitTurn()`：

1. `store.create(conversationId, ...)`：`MemoryConversationStore.create()` 发现内存会话已存在，直接返回，**不触发 `afterMutation("created")`**，因此不会重新写盘。
2. `sessionRuntime.createSession()` → `SqliteSessionItemStore.create()` → `readSessionItemState()` 查 `sessions` 行，查不到 → 抛 `会话不存在，无法初始化条目`。

内存实现 `MemorySessionItemStore.create()` 对已存在会话是幂等返回，SQLite 实现却在缺行时抛错，两条实现语义分叉。进入 Turn 后若行仍缺失，`itemRecorder.finishTurn()` 写 `turn-end` 同样失败，于是 UI 拿不到终态事实。

UI 侧的死锁是派生结果，不是独立根因：`replyPending = Boolean(activeTurnId || activeMessageId || sendPending)`，其中 `active*` 只有 `turn-end` 帧能清除、`sendPending` 只有 `waitForOutcome()` 返回才清除，而后者只认 `turn-end`、无超时。终态帧缺失时三者都卡住；`ChatFeaturePanel.startNewConversation()` 里还有 `if (replyPending) return` 静默吞掉点击。

## 修复

- `SqliteConversationStore.create()` 在 `super.create()` 之后检查 `sessions` 行：若不存在则用内存会话记录 `persist()` 补回行，再调用 `items.create()`。补行使用 `writeSessionRow` 的 INSERT 默认值（`next_seq = 1`、`message_count = 0`），与清空后游标归零一致。
- `MemoryConversationStore.requireSession()` 从 `private` 改为 `protected`，供子类在不重复实现查询逻辑的前提下拿到权威内存记录。
- 清空仍保持既有语义：删掉会话行与条目行、内存快照归零、从历史列表消失；不把空会话留在盘上。
- UI 与 worker 协议不改。`turn-end` 恢复发布后，`replyPending` 的三个来源都能正常归零，按钮与输入框自然恢复。

## 决定

- 补行放在 `create()`，不放进 `SqliteSessionItemStore.create()`：会话行的唯一 writer 是 `SqliteConversationStore.persist()`，条目存储只维护游标，不能让它反过来写会话元数据。
- 不让 `clear()` 保留空会话行：既有 Note 与测试都要求清空后会话从历史消失；补行只发生在下一次显式 `create()`。
- 不给 `waitForOutcome()` 加超时、不在发送失败时本地清 `activeTurnId/activeMessageId`：那些字段是 Agent 事实，UI 不得推演或伪造。终态帧恢复后死锁自然解除。

## 曾考虑的替代方案

- **让 `afterMutation("cleared")` 只删条目、保留会话行并重置游标：** 可行但会改变清空的既有可见语义（空会话行需要靠 `message_count > 0` 过滤隐藏），并要改既有测试断言；本轮选择更小的补行修复。
- **让 `SqliteSessionItemStore.create()` 缺行时 INSERT 一行：** 舍弃。条目存储会获得写会话元数据的能力，形成第二个 writer，破坏 store 的单写入面。
- **UI 在发送失败时清空本地 busy 状态：** 舍弃。这会伪造「没有活动 Turn」，而 Agent 侧可能仍有真实在跑的 Turn；状态来源必须是终态事实。
- **给 `waitForOutcome()` 加固定超时：** 舍弃。超时应答无法给出权威结论，只会把死锁换成错误提示；根因修好后不需要用超时掩盖。

## 后果与防回退

- 清空后第一次发消息会重新创建磁盘会话行，Turn 正常启动、收口、`turn-end` 正常发布，UI 按钮与输入框恢复。
- `MemorySessionItemStore.create()` 与 `SqliteSessionItemStore.create()` 现在都满足「内存会话存在即可幂等初始化条目」的契约；新增实现必须遵守。
- 后续修改 `afterMutation("cleared")` 时必须保证下一次 `create()` 能补回行；不能只在测试里绕过。

## 验证

- `apps/agent/test/core/transcript/sqliteConversationStore.test.ts`：清空后 `create()` 可重建行，随后 `items.create()`/`appendItems()` 正常，`seq` 从 1 开始。
- `apps/agent/test/conversation/sessionRuntimeIntegration.test.ts`：清空 → 再发送 → 等 Turn 结束，断言 `turn-end` 帧存在且状态为 `complete`，覆盖用户实际路径。
- 定向运行 agent 包 typecheck、biome 与上述测试；提交前跑 `pnpm verify` 与 `pnpm notes:check`。

## 风险

- 清空后、下一次 `create()` 之前若进程退出，空会话行不存在，会话不会出现在历史里——这是既有语义，不是回归。
- 补行使用内存快照重建 `state_json`；若内存与磁盘因其它故障分叉，补行以内存为准。当前架构中内存是唯一写入工作集，故可接受。
