# Note：摘要压缩作为 transcript 条目

状态：已实施

当前进展：实施顺序 1–7 步全部完成。摘要压缩已作为 `session_items` 的 `compaction` 行落库，`ContextState.checkpoints`、`contextCheckpoint.ts`、`contextBoundary.ts`、恢复期懒迁移与只读适配均已删除；`apps/agent` 全量测试、全仓 `pnpm verify` 通过。旧数据不兼容：带 `checkpoints` 的旧 `state_json` 在严格解码时直接失败，不做迁移（当前仅本机自用，接受该行为）。

## 问题

压缩的边界与内容目前挂在会话旁路状态里，不在 transcript 里：

- 摘要正文与边界 `throughMessageId` 存在 `ContextState.checkpoints`，随 `sessions.state_json` 持久化；
- 被引用的消息存在 `session_items`，由 `foldSessionItems` 折成 `ConversationMessage`；
- 两边靠消息 ID 对账，投影时再用 `messagesAfterCheckpoint` 做 `findIndex`。

这条设计已经产生三个问题：

1. **边界可能悬空，且悬空后无恢复路径。** `throughMessageId` 取的是压缩那一刻 transcript 的最后一条消息；压缩发生在模型请求之前，此时最后一条常常是本轮刚创建的 assistant 占位消息。它可能没有任何 part 结算，因此从未落成 `session_items`。进程重启后 `refresh()` 从条目重建消息视图，这条消息不再存在，`messagesAfterCheckpoint` 返回 `undefined`，`decideCompaction` 直接以 `checkpoint-invalid` 跳过。此后每次请求都读同一个坏边界；判断先于阈值也先于 `force`，连 provider 超限的强制压缩也被拦掉。
2. **压缩会把仍在增长的活跃消息切在边界之前。** 只要活跃消息已结算了一部分（例如上一步的工具调用），`throughMessageId` 就会取它。投影按消息 ID 切分，整条消息被排除在尾段之外，而摘要生成时它还不完整：这一步新到达的内容既不在摘要里，也不在请求里。多步工具循环中，模型可能看不到自己刚执行过的工具结果。
3. **压缩事实不可回放。** 摘要只存在于 `state_json`，与消息的事实源分离；崩溃恢复、迁移和排查都需要额外读另一张表。UI 的压缩边界只是从旁路状态投影出来的卡片，不是 transcript 的一行。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/schema/session/item.ts`（条目契约）
  - `packages/shared/src/schema/session/fold.ts`（条目折叠）
  - `apps/agent/src/core/transcript/`（store 端口、内存与 SQLite 实现、持久化迁移）
  - `apps/agent/src/core/context/compaction/`（计划、摘要、写回）
  - `apps/agent/src/core/context/projection.ts` 与三个领域的消息构造
  - `apps/agent/src/core/session/sessionAssembly.ts`
  - `apps/agent/src/{coding,conversation,interview}/application.ts`（快照组装）
- UI/进程/协议/持久化表面：
  - **不改** `conversationSnapshotSchema` 与 `contextCompactionBoundarySchema`，远程旧端解析不变；
  - 持久化新增 `session_items.kind = "compaction"`；`sessions.state_json` 不再含 `checkpoints` 字段。
- 相关 Note：`docs/notes/implemented/architecture/2026-12-08-context-overflow-and-compaction-failures.md`、`docs/notes/proposed/bug-fix/2026-12-08-context-compaction-reliability.md`。

## 决定

把一次成功的摘要压缩写成 `session_items` 的一行，边界由条目位置决定，不再引用另一条消息的 ID。

### 数据模型

`sessionItemKindSchema` 增加 `"compaction"`，payload 形状：

```ts
{
  kind: "compaction",
  summary: string,
  /** 权威边界：此 seq 及之前的条目已被摘要，之后的消息原样投影。 */
  throughSeq: number,
  /** 展示锚点：最后一条被摘要的消息；找不到时 UI 退化为无锚点卡片。 */
  throughMessageId?: string,
  /** 摘要后仍以原文投影的用户消息条目 id；缺失时跳过该条。 */
  retainedUserItemIds?: string[],
  /** 截至本条的累计摘要消息数，供 UI 展示。 */
  messageCount: number,
  omittedMessages?: number,
  summaryInputTruncated?: boolean,
  instructions?: string,
  trigger: "auto" | "manual",
  reason?: CompactionReason,
}
```

约束：

- `itemId` 由压缩操作 id 派生（`compaction:<operationId>`），`seq` 仍由 `session_items` 在同一事务内分配；重复写入命中唯一约束即 no-op。
- `throughSeq` 必须落在**消息边界**上：取最后一条被摘要消息的最后一个条目的 `seq`，绝不指向未落库的消息，也不落在消息中间。
- 只有 `complete` 一次成功压缩才写行；失败、取消继续留在 `ContextCompactionStatus`，避免噪声行，也避免把失败当成边界。
- `retainedUserMessages` 不再存正文，只存条目 id；条目缺失时跳过，摘要仍然有效。

### 读取与投影

- `foldSessionItems` 跳过 `compaction` 行（与 `turn-end` 同级），不把它折成用户可见消息；同时新增“带 seq 的折叠”（每条消息的首、末条目 `seq`），供切分使用。
- 新增 `ContextTranscript` 端口，只回答上下文问题：
  - `contextFrame(conversationId)`：一次全量读取同时给出 `{ messages, compaction? }`，压缩判定用它；
  - `latestCompaction(conversationId)`：最新一条完成的压缩事实；
  - `sequencedMessages(conversationId, { afterSeq? })`：消息与其首、末 `seq`；
  - `contextView(conversationId)`：`{ compaction?, retained, tail }`；
  - `boundaries(conversationId)`：给快照用的边界投影。
  内存实现按数组扫描；SQLite 只有 `boundaries`（`latestCompaction`）走 `(conversation_id, kind, seq)` 定向读压缩行，`contextFrame` 与 `contextView` 各自一次 `readCursor` + `readItems` 做全量折叠，`retained` / `tail` 从同一次折叠派生，不再各自重读。
- 投影只保留 `projectContextView`：它消费 `contextView`，自己不再按消息 ID 切分，也不再读旁路检查点。
- 快照的 `contextCompactionBoundaries` 由应用层从 `ContextTranscript.boundaries` 组装，`ConversationStore.snapshotOf` 不再投影任何旧检查点边界。`contextCompaction` 生命周期状态仍留在 `ContextState`。

### 写入与判定

- `ContextCompactor` 的依赖改为：`ContextTranscript`（读）、`SessionItemStore`（写条目）、`ContextStateStore`（生命周期与 usage）。
- 摘要范围 = 上一次压缩的 `previousSummary` + `seq > previous.throughSeq` 的消息；保留用户消息仍从全量消息里按 `retainedUserTokens` 挑选，存条目 id。
- 新边界：先按预算确定摘要后要原样保留的尾段起点，`throughSeq` 取尾段起点前一条消息的末 `seq`；没有可保留尾段时取当前最后一条消息的末 `seq`。
- 尾段预算公式：`tailBudget = max(0, postCompactTarget - retainedUserTokens - summaryMaxTokens)`；`tailBudget < MIN_TAIL_TOKENS`（1 000）时不保留尾段，整个 `seq > previous.throughSeq` 区间都进入摘要。仍在流式写入的消息优先整条留在尾段，绝不切开。强制压缩（手动 / provider 超限恢复）不按目标留尾段，只保留流式消息。
- 判定：待摘要消息就是 `seq > previous.throughSeq` 的部分；`CompactionSkipReason` 删除 `checkpoint-invalid`。压缩行缺失、`throughSeq` 不命中任何消息末条目都按“没有压缩”处理；只有在确实存在旧压缩记录却解析不到边界时才清除 `usageAnchor`，下一次请求重新压缩。任何情况下都不再出现“永远跳过”。
- 压缩成功写入行后清除 `usageAnchor`；`throughSeq` 变化即视为投影变化。

### 自动压缩与手动压缩的落库路径

两种压缩只在触发来源上不同，落库是同一条 `compaction` 条目、同一条写入路径：

| 字段 | 自动压缩 | 手动压缩 |
| --- | --- | --- |
| `trigger` | `"auto"` | `"manual"` |
| `reason` | `"threshold"` 或 `"provider-overflow"` | `"manual"` |
| `instructions` | 不传 | 用户一次性输入（≤ 4000 字） |
| `force` | `false`（provider 超限恢复可越过熔断） | `true`，跳过阈值判断 |
| `operationId` | 压缩开始时生成，重试沿用 | 由 Scheduler 提供，重试沿用 |

写入步骤：

1. 摘要生成成功、非空且未超预算后，在内存里算出 `throughSeq`（尾段起点前一条消息的末条目 `seq`）与 `retainedUserItemIds`。
2. 一次 `SessionItemStore.appendItems` 写入：`itemId = compactionItemId(operationId)`、`status = "complete"`、`createdAt`、无 `turnId` / `messageId`，payload 为上述压缩事实。`seq` 由条目存储在事务内分配；同一 `operationId` 重复写入命中 `item_id` 唯一约束即 no-op。
3. 写 `ContextState`：`compaction` 生命周期置 `succeeded`；清除 `usageAnchor`。
4. 写完后通过 `onStatus(conversationId)` 通知宿主推送新快照；边界面板与消息列表都来自条目，不来自 `state_json`。宿主用 `loadSnapshotWithBoundaries(store, transcript, id)` 读取含边界的快照，三个领域与 assembly 共用同一个 helper。

失败与取消不写条目：只更新 `ContextState.compaction`（`failed` / `aborted`、失败计数、熔断时间），因此不会留下假的压缩边界。若进程在“条目已写、状态未写”之间崩溃，条目仍是权威事实；重启按条目重建，状态只用于 UI 展示。

`compaction` 条目不是聊天消息：`foldSessionItems` 跳过它，UI 时间线只投影为压缩边界卡片；模型上下文由 `contextView` 组装为「保留用户消息 → 摘要 → 尾段」。

### 旧数据兼容

不做迁移。旧数据只有 `state_json.contextState.checkpoints[]`，锚点是消息 id；新事实是 `session_items` 的 `compaction` 行。

- 删除 `ContextState.checkpoints`、`contextCheckpoint.ts`、`contextBoundary.ts`、`memoryStore.snapshotOf` 的旧边界投影、`SessionRecoveryCoordinator.migrateLegacyCompaction` 端口与 `sessionAssembly` 接线。
- `contextStateSchema` 是 `strictObject`：删除 `checkpoints` 后，带该字段的旧 `state_json` 在解码时直接失败，即旧会话不能被读取。
- 曾考虑保留一个发布周期的只读适配与懒迁移，但当前只有本机自用、尚无外部用户，兼容窗口与迁移测试的维护成本高于收益，直接放弃（决定见“曾考虑的替代方案”）。
- 回滚只能恢复发布前的 `sessions.sqlite` 备份；旧版本读到新的 `compaction` kind 会在严格解码时失败。

### 实施顺序

1. `shared`：新增 kind 与 payload、带 seq 的折叠、测试。（已完成）
2. `transcript`：`ContextTranscript` 的内存与 SQLite 实现、测试。（已完成）
3. `context/compaction`：改判定与边界、写行、删 `checkpoints`、清 `usageAnchor`、测试。（已完成）
4. 投影与三个领域：`contextView` 接线、快照边界组装、测试。（已完成）
5. 清理旧旁路投影及其辅助函数。（已完成）
6. 删除兼容层与文档：`ContextState.checkpoints`、`contextCheckpoint.ts`、`contextBoundary.ts`、旧边界投影、迁移端口；Note 转 `implemented`。（已完成）

### 当前实现要点（与提案的对应）

- `ContextCompactor` 依赖 `ContextTranscript` + `SessionItemStore` + `ContextStateStore`，不再依赖 `ConversationStore`；成功路径固定为“摘要成功 → 写 `compaction` 条目 → 写状态（`usageAnchor` / 失败计数）→ `onStatus` 推送”。
- 入口 `ContextCompactor.prepare` 统一处理自动、手动与 provider 超限恢复；`trigger` / `reason` / `instructions` / `force` / `operationId` 是唯一差异。
- `plan.ts` 用 `SequencedSessionMessage.lastSeq` 切分，尾段预算公式与 `MIN_TAIL_TOKENS` 如上；`retainedUserItemIds` 只从已摘要区间挑选，放不下的整条跳过，不复制或截断正文。
- `contextTranscript.ts` 的 `contextView` 返回 `retained`（从同一次全量折叠按 id 取回用户消息）+ `tail`（`lastSeq > throughSeq`）；`contextFrame` 与 `contextView` 共用一次读取；`compaction` 行不进消息列表，也不存在旧检查点适配。
- `SessionRecoveryCoordinator.run` 固定为“收口事实 → 重建消息视图 → 续跑 queued Turn”；不再有迁移步骤。
- `projection.ts` 只保留 `projectContextView`；`projectContextMessages`、`latestCheckpoint` 与 `messagesAfterCheckpoint` 已删除。`transcript` 在 `conversation` / `coding` / `interview` 的消息构造与 Bot 工厂里是必填依赖。
- 测试夹具已把消息物化为真实条目，避免测试合成 `seq` 与存储分配 `seq` 冲突；只验证消息投影的单元测试使用 `test/support/storeBackedTranscript.ts` 这个只读替身。
- `contextStateSchema` 移除 `checkpoints`；`snapshotOf` 不再投影旧边界；`anchorSide` 不再由 Agent 产生（共享快照的 `ContextCompactionBoundary.anchorSide` 仍保留可选，仅为兼容 UI）。

## 模块边界

- `@answra/shared/schema`：只加数据形状与折叠规则，不判断何时压缩、摘要写什么。
- `core/transcript`：条目是唯一写入事实；负责 `seq` 分配、按 `seq` 切分、折叠与持久化，不解析摘要语义。
- `core/context`：拥有压缩策略（触发、范围、保留预算、摘要生成）与 `ContextState` 生命周期；不再拥有“边界正文”这份第二事实。
- `core/session`：只提供恢复时机（`SessionRecoveryCoordinator` 端口），不解析检查点、不写压缩条目。
- 领域应用：只组装快照与模型上下文，不复制切分逻辑；投影统一走 `ContextTranscript.contextView`。
- 协议：`compaction` 条目只在 Agent 进程内读写，不进入 `ConversationSnapshot` 或 worker 帧。

## 曾考虑的替代方案

- **只把边界从消息 ID 换成 `seq`，仍存 `state_json`（方案 B）：** 能消除悬空，但压缩仍不是 transcript 的一行，摘要正文仍与消息分表，快照仍是旁路投影；写入仍分两步（写状态、写消息），失败窗口仍在。舍弃。
- **给 `ConversationMessage` 增加第三种 role：** `conversationMessageSchema` 是 `strictObject`，UI、CLI TUI、远程 controller 和投影都消费它；新增角色会同时破坏展示与旧端解析。舍弃。
- **只做提案中的兜底修复（找不到边界就丢弃并重压）：** 成本最低，但不解决“活跃消息被切走”和事实源分裂。仍作为边界缺失时的兜底，不作为终态。
- **失败也写一行：** 会把一次失败永久留在用户可见 transcript；当前失败已有 `ContextCompactionStatus` 展示，先不引入噪声。
- **用 provider 原生压缩替代：** 依赖 provider 协议与可回放窗口，当前产品不承诺；不采用。
- **启动时全库扫描并迁移 / 恢复期懒迁移 / 只读适配兼容一个周期：** 都建立在“必须保留旧摘要”的前提上。既然尚无外部用户、旧数据可直接丢弃，迁移代码与兼容窗口只增加维护与测试成本。舍弃。
- **在 `ContextTranscript` 读取时顺手写迁移行：** 读路径产生写副作用，清理 `state_json` 还需要另一个 store，无法在同一处保证一致。舍弃。
- **直接删除旧检查点、不做迁移：** 采用。旧会话重新打开时会因 `strictObject` 解码失败而不可读，而不是静默丢摘要后重发全量历史；对当前自用场景可接受。

## 验证

- 可观察结果：每次成功压缩后 `session_items` 多一条 `compaction` 行；重启后边界仍可解析；不再出现 `checkpoint-invalid` 跳过。
- 自动化验证：
  - SQLite 往返：写入、读取、重复 `itemId` no-op、`clear` 一并清除；
  - 折叠：`compaction` 行不进消息列表，带 seq 折叠首末 `seq` 正确；
  - 切分：`seq > throughSeq` 的消息完整；跨消息边界不会被切开；
  - 活跃消息：压缩时仍在流式的消息完整留在尾段，下一步请求包含已结算的工具调用与结果；
  - 快照：`contextCompactionBoundaries` 与现状字段一致，远程旧端可解析；
  - 锚点：写入压缩行后 `usageAnchor` 被清除；
  - 旧数据：带 `checkpoints` 的 `state_json` 在严格解码时失败（预期的不兼容行为）。
- 需要的实机验证：长工具循环中途触发压缩，下一步模型请求仍包含刚执行的工具结果；重启后继续同一会话，压缩正常且不会反复压到超限。

## 后果与防回退

- **降级不兼容：** 新 kind 会让旧版本的严格解码失败，且旧 `checkpoints` 数据不再被读取。回滚需恢复发布前的 `sessions.sqlite` 备份。
- **保留用户消息靠条目 id：** 当前只有删除整个会话会删条目，引用安全；若未来支持局部裁剪/回滚，必须沿用“引用缺失就跳过”的规则。
- **快照边界改到应用层组装：** 漏掉某条 `loadSnapshot` 路径会丢边界卡片。用一个共享 helper 收口，并给三个领域各补一条断言。
- **性能（已知开销）：** 每次上下文准备都会全量折叠消息（`contextFrame`）来判断压缩，快照每次都读全部 `compaction` 行。SQLite 走 `(conversation_id, seq)` 与 `(conversation_id, kind, seq)` 索引，不整表扫描元数据；`contextView` 与 `contextFrame` 已合并为单次全量读取，`retained` / `tail` 不再各自重读。压缩判定需要完整 `seq` 边界，这份全量折叠是刻意的成本。
- **不解决：** 陈旧的 provider 实测锚点、摘要输入选择过窄、摘要质量。这些仍在 `2026-12-08-context-compaction-reliability` 提案里单独处理。
