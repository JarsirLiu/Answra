# Note：压缩条目必须走条目漏斗发布

状态：已实施

## 问题

`ContextCompactor` 直接把 compaction 条目写进 `SessionItemStore`，绕过了 `SessionItemRecorder`。漏斗承担的三件事里只做了第一件：写条目做了，发布 durable 帧和推进内存快照 `lastSeq` 都没做。

后果有两个。压缩条目已经占了 `seq`，但快照 `lastSeq` 停在旧值。界线此前靠 `loadSnapshotWithBoundaries` 单独叠加 `contextCompactionBoundaries` 传给宿主，看起来正常；但 CLI TUI 的 `applySnapshot` 用 `snapshot.lastSeq < view.lastSeq` 丢弃过期快照，而 TUI 的缺口重读（`readFramesAfter`）直接按 `seq` 读 store、不经过快照 —— 视图游标一旦越过快照游标，此后携带压缩边界的快照就会被静默丢弃。

同时这条路径让测试只能锁定错误行为：`apps/agent/test/coding/application.test.ts` 当时写的是 `expect(snapshot.lastSeq).toBeLessThan(compactionItem.seq)`，等于把已知缺陷固化成规范。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/core/context/compaction/compactor.ts`：注入的口子从 `SessionItemStore` 换成窄写入口 `appendCompactionItem`。
  - `apps/agent/src/core/session/itemRecorder.ts`：新增 `appendCompactionItem`，复用 `appendDrafts` → `publishItems`。
  - `apps/agent/src/core/session/sessionAssembly.ts`：调整装配顺序，先建 recorder 再建 compactor；`onTurnFinished` 晚绑定到 `ContextPreparation`。
- 测试：`apps/agent/test/core/context/compactor.test.ts`、`apps/agent/test/core/context/preparation.test.ts`、`apps/agent/test/coding/application.test.ts`。
- UI/进程/协议/持久化表面：durable 帧通道新增 `compaction` 条目帧；共享 schema、远程协议、SQLite 表结构均未改。
- 相关 Note：[上下文压缩的可靠性缺口与观测提案](../../proposed/bug-fix/2026-12-08-context-compaction-reliability.md)、[压缩后陈旧实报](../../implemented/bug-fix/2026-12-09-compaction-stale-usage-anchor.md)。

## 根因

压缩与普通消息在装配时就是两条路：`sessionAssembly` 先创建 `ContextCompactor`（只注入 `items`），后创建 `SessionItemRecorder`，压缩器根本拿不到漏斗。于是压缩器写条目时只能 `items.appendItems`，而「写条目 → `frames.publish` → `store.advanceLastSeq`」这三步里后两步只存在于 `SessionItemRecorder.publishItems`。

对照 opencode：它的压缩是独立 `type: "compaction"` 消息，但和普通消息共用同一张表、同一个 `seq` 空间、同一个 `appendMessage` 投影入口，所以游标天然前进。数据模型不必改，缺的只是「走同一条写入路径」。

## 决定

### 1. 压缩器只拿窄写入口

`ContextCompactorOptions` 去掉 `items: SessionItemStore`，改成 `appendCompactionItem(conversationId, draft)`。拿不到 `appendItems` 就写不出不发布的条目，绕过在结构上不可能发生，而不是靠纪律约定。

### 2. 写入口固定接到 recorder

`sessionAssembly` 把它接成 `recorder.appendCompactionItem(...)`，由 `appendDrafts` → `publishItems` 一次完成写条目、发布 durable 帧、推进 `lastSeq`。

### 3. 装配顺序是契约

recorder 必须先于 compactor 存在；recorder 的 `onTurnFinished` 需要 compactor 装配出的 `ContextPreparation`，因此同步晚绑定，装配未完成就收到回调直接抛错，不做静默跳过。

### 4. 明确不做

- 压缩条目仍是 `kind: "compaction"` 的独立条目，不伪装成 user / assistant 消息。
- 不新增共享快照字段，不改远程协议，不改 SQLite schema。
- 压缩条目不进入用户可见时间线：`packages/ui` 的 `foldSessionItemFrame` 对 `compaction` 只推进游标。

## 修复

- `ContextCompactorOptions` 的 `items` 换成 `appendCompactionItem`，`writeCompactionItem` 只调用它。
- `SessionItemRecorder.appendCompactionItem` 走既有 `appendDrafts`，不新增第二条写入路径。
- `sessionAssembly` 调整顺序并晚绑定 `onTurnFinished`。
- 三处测试夹具改为注入同签名的写入口；`application.test.ts` 的手动压缩用例改为断言 `lastSeq >= compactionItem.seq` 且 durable 帧已发布。

## 曾考虑的替代方案

- **让 `ContextCompactor` 直接依赖 `SessionItemRecorder`：** 舍弃。context 层会反向依赖 session 层漏斗，依赖方向倒置；窄函数类型既能拿到正确路径，又不引入这条边。
- **保持现状，只在 Note 里记录 `lastSeq` 落后：** 舍弃。测试只能写 `toBeLessThan`，等于把已知缺陷写成规范，TUI 那条快照丢弃守卫也已经埋下。
- **压缩条目也走 `StepEventRecorder.append`：** 舍弃。`append` 的语义是「step 模型流事件 → 条目」，压缩不是模型流事件，硬套会把两种事实混进一个入口。
- **让压缩器写条目后自己 publish + advanceLastSeq：** 舍弃。发布与游标推进是漏斗职责，分散到两处后第三条写入路径迟早会漏掉其中一步。
- **新增独立的压缩 durable 事件类型：** 舍弃。条目帧已能承载任意 `SessionItem`，新增事件类型要同步改远程协议与所有订阅方，收益为零。

## 后果与防回退

- `ContextCompactor` 不得再持有 `SessionItemStore`。重新引入它等于重新打开绕过通道。
- 压缩条目的 durable 帧与 `lastSeq` 推进由 `SessionItemRecorder` 唯一负责；任何新的「上下文事实」条目都必须走同一入口。
- durable 帧通道会出现 `compaction` 条目。所有订阅方必须把未知种类按忽略处理；`presenceFrameOf` 的 `default` 分支返回 `"other"`，`foldSessionItemFrame` 只推进游标，两处都已确认符合。
- TUI 可能在快照前收到该帧，`foldFrame` 会因 `seq` 不连续触发一次 `resync` 重读。这是既有缺口补齐机制的预期行为。
- 装配顺序若被改回「先 compactor 后 recorder」，会在运行时抛「会话装配未完成」，而不是静默退化。

## 验证

- `apps/agent/test/coding/application.test.ts`「records the manual compaction lifecycle in the context state」：断言 `snapshot.lastSeq >= compactionItem.seq`，并从 `SessionFrameBus` 订阅到 `itemId` 相同的 `compaction` durable 帧（`seq` 与条目一致）。改动前该断言为 `lastSeq < seq` 且无帧。
- `apps/agent/test/core/context/compactor.test.ts`「writes the compaction item through the injected funnel exactly once」：压缩成功后写入口恰好被调用一次，`draft` 为 `compaction:<operationId>`、`payload.throughSeq` 正确。
- `apps/agent/test/core/context/preparation.test.ts`：连续两次压缩仍通过（边界 `seq/throughSeq/messageCount` 单调、`retainedUserItemIds` 不重复、摘要只调两次），证明走漏斗后投影顺序不变。
- 命令：`pnpm --filter @answra/agent test`（158 文件 / 1270 用例全过）。
- 未做：CLI TUI 实机长工具循环验证（压缩行可见性）。
