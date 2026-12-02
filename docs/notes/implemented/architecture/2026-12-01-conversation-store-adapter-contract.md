# Note：ConversationStore adapter 共享行为契约

状态：已实施

## 问题

桌面与 CLI 当前使用 SQLite transcript adapter，测试分别覆盖内存 store 和 SQLite store，但没有一组相同的行为规格同时运行在两种 `ConversationStore` 实现上。未来添加服务端数据库时，单独测试新 adapter 容易遗漏会话创建、Turn 生命周期和清空语义差异。

## 涉及范围

- 代码/模块：`apps/agent/src/core/transcript/store.ts`、`memoryStore.ts`、`persistence/sqlite/sqliteConversationStore.ts`、`apps/agent/test/core/transcript/conversationStoreContract.test.ts`
- UI/进程/协议/持久化表面：Agent transcript store adapter 行为
- 相关 Note：[可部署演进的分布式 Agent 平台](../../proposed/architecture/2026-12-01-deployable-distributed-agent-platform.md)、[会话持久化契约](../../proposed/architecture/2026-11-23-session-persistence-contract.md)

## 决定

新增共享契约测试，将同一组规格运行于 Memory 与 SQLite `ConversationStore`：scope 和快照创建、assistant Turn 流式更新与收口、活动 Turn 清空保护及收口后的清空行为。SQLite harness 使用真实临时数据库；测试不检查 SQL 形状或私有实现。

现有 `SessionItemStore` 已在 `sessionItemStore.test.ts` 对 Memory 与 SQLite 共用契约测试，覆盖 seq 分配、幂等追加、消息计数、Turn 收口、分页、清空和缺失会话错误，本次不复制该测试。

## 模块边界

- `ConversationStore` 与 `SessionItemStore` 继续作为 Agent 领域端口。
- 每个持久化 adapter 都运行相同的端口契约测试。
- 本测试证明可观察行为一致，不证明两个独立 store 适配器具备共享事务；SQLite 当前由组合 adapter 共用连接，服务端实现仍须单独证明 session/item 原子性。
- 多租户授权、workspace 资源引用和分布式并发 claim 不属于本地 adapter 契约测试的覆盖范围。

## 曾考虑的替代方案

- **分别扩充 SQLite 与 Memory 专属测试：** 舍弃。两套断言会逐渐不一致，无法作为新增 adapter 的共同规格。
- **现在新增 PostgreSQL fake adapter：** 舍弃。没有真实服务端 schema、认证主体或事务实现；fake 不能证明数据库事务和租户隔离。

## 后果与防回退

- 新增 `ConversationStore` adapter 时，必须将其加入共享 contract harness。
- 新增服务端持久化时，另补组合级事务、主体隔离和并发写入测试；不能把本契约测试描述成迁云证明。

## 验证

- `pnpm --filter @answra/agent test -- test/core/transcript/conversationStoreContract.test.ts`
- `pnpm notes:check`
